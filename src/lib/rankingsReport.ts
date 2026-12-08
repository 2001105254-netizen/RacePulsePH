import type { jsPDF as JsPDFInstance } from 'jspdf';
import { Race, RunnerResult } from '../types';
import { formatPenaltyBadgeLabel } from './penalties';
import { isUnnamedFreeSlot, runnerDivisionLabel, runnerEntryCategory } from './raceEntry';
import { orderFemaleOverallResults } from './timing';

function formatReportFinishTime(result: RunnerResult): string {
  const base = result.finishTime || '--';
  if (result.penaltySeconds && result.penaltySeconds > 0) {
    return `${base} (${formatPenaltyBadgeLabel(result.penaltySeconds)})`;
  }
  return base;
}

type JsPdfWithAutoTable = JsPDFInstance & { lastAutoTable?: { finalY?: number } };

function nextAutoTableY(pdf: JsPDFInstance, fallback: number, offset: number): number {
  const finalY = (pdf as JsPdfWithAutoTable).lastAutoTable?.finalY;
  return (typeof finalY === 'number' && Number.isFinite(finalY) ? finalY : fallback) + offset;
}

function runnerName(result: RunnerResult): string {
  return isUnnamedFreeSlot(result.runnerProfile) ? 'FREE SLOT' : (result.runnerProfile?.fullName || `Bib ${result.bibNumber}`);
}

function appendFooter(pdf: JsPDFInstance): void {
  const pages = pdf.getNumberOfPages();
  for (let page = 1; page <= pages; page += 1) {
    pdf.setPage(page);
    pdf.setFontSize(7);
    pdf.setTextColor(115, 115, 115);
    pdf.text('RacePulsePH • Official race-day report', 14, 291);
    pdf.text(`Page ${page} of ${pages}`, 196, 291, { align: 'right' });
  }
}

// Produces one printable document containing every completed division and
// every configured age-category standing. It uses the same result/rank values
// already visible in the timing console, so the report cannot diverge from
// the live leaderboard.
export async function generateRankingsReportPdf(race: Race, results: RunnerResult[], distanceFilter?: string): Promise<boolean> {
  const finishers = results.filter((result) => (
    result.overallRank !== undefined
    || result.rank !== undefined
    || (result.podiumIneligible && Boolean(result.finishTime) && !result.disqualified)
  ) && (!distanceFilter || result.runnerProfile?.distance === distanceFilter));
  if (finishers.length === 0) return false;

  const [{ jsPDF }, { default: autoTable }] = await Promise.all([
    import('jspdf'),
    import('jspdf-autotable'),
  ]);
  const pdf = new jsPDF();
  const generatedAt = new Date().toLocaleString('en-PH');
  const sanitizedName = race.name.trim().replace(/[^a-zA-Z0-9_-]/g, '_') || 'Race';

  const header = (title: string, subtitle: string) => {
    pdf.setFillColor(20, 20, 20);
    pdf.rect(0, 0, 210, 26, 'F');
    pdf.setFont('helvetica', 'bold');
    pdf.setFontSize(15);
    pdf.setTextColor(255, 255, 255);
    pdf.text(race.name.toUpperCase(), 14, 11);
    pdf.setFontSize(8.5);
    pdf.setTextColor(245, 158, 11);
    pdf.text(`${title}  |  ${subtitle}  |  GENERATED ${generatedAt}`, 14, 18);
  };

  const reportScope = distanceFilter ? `${distanceFilter.toUpperCase()} • ${finishers.length} FINISHERS` : `${finishers.length} FINISHERS`;
  header('OFFICIAL RANKINGS REPORT', reportScope);
  let cursorY = 34;

  const divisionGroups = new Map<string, RunnerResult[]>();
  for (const result of finishers) {
    const division = runnerDivisionLabel(result.runnerProfile);
    const group = divisionGroups.get(division) || [];
    group.push(result);
    divisionGroups.set(division, group);
  }

  Array.from(divisionGroups.entries())
    .sort(([a], [b]) => a.localeCompare(b, undefined, { numeric: true }))
    .forEach(([division, group]) => {
      if (cursorY > 250) {
        pdf.addPage();
        header('OFFICIAL RANKINGS REPORT', reportScope);
        cursorY = 34;
      }
      pdf.setFont('helvetica', 'bold');
      pdf.setFontSize(11);
      pdf.setTextColor(220, 38, 38);
      pdf.text(`${division.toUpperCase()} • OVERALL STANDINGS`, 14, cursorY);
      autoTable(pdf, {
        startY: cursorY + 4,
        head: [['Rank', 'Bib', 'Runner / Team', 'Finish Time', 'Method']],
        body: group
          .sort((a, b) => {
            if (a.finishSeconds !== undefined && b.finishSeconds !== undefined && a.finishSeconds !== b.finishSeconds) {
              return a.finishSeconds - b.finishSeconds;
            }
            return (a.overallRank ?? a.rank ?? 999999) - (b.overallRank ?? b.rank ?? 999999);
          })
          .map((result) => [
            result.podiumIneligible ? 'NR' : `#${result.overallRank ?? result.rank}`,
            result.bibNumber,
            result.podiumIneligible
              ? `${runnerName(result)} (${result.podiumIneligibleReason || 'Not eligible for podium'})`
              : runnerName(result),
            formatReportFinishTime(result),
            result.penaltySeconds && result.penaltySeconds > 0
              ? `${result.timingMethod === 'gun' ? 'Gun' : 'Chip'} + ${formatPenaltyBadgeLabel(result.penaltySeconds)}`
              : result.timingMethod === 'gun' ? 'Gun time' : 'Chip time',
          ]),
        styles: { fontSize: 8, cellPadding: 2.5, textColor: [40, 40, 40] },
        headStyles: { fillColor: [30, 30, 35], textColor: [255, 255, 255], fontStyle: 'bold' },
        alternateRowStyles: { fillColor: [248, 248, 250] },
        columnStyles: { 0: { halign: 'center', cellWidth: 17 }, 1: { halign: 'center', cellWidth: 28 }, 3: { halign: 'center', cellWidth: 28 }, 4: { halign: 'center', cellWidth: 25 } },
        margin: { left: 14, right: 14 },
      });
      cursorY = nextAutoTableY(pdf, cursorY, 10);
    });

  const ageGroups = new Map<string, RunnerResult[]>();
  for (const result of finishers) {
    if (result.podiumIneligible || !result.categoryLabel || result.categoryRank === undefined) continue;
    const key = `${runnerDivisionLabel(result.runnerProfile)}|||${result.categoryLabel}`;
    const group = ageGroups.get(key) || [];
    group.push(result);
    ageGroups.set(key, group);
  }

  if (ageGroups.size > 0) {
    pdf.addPage();
    header('AGE-CATEGORY STANDINGS', `${reportScope} • OVERALL WINNERS EXCLUDED`);
    cursorY = 34;

    Array.from(ageGroups.entries())
      .sort(([a], [b]) => a.localeCompare(b, undefined, { numeric: true }))
      .forEach(([key, group]) => {
        const [division, category] = key.split('|||');
        if (cursorY > 250) {
          pdf.addPage();
          header('AGE-CATEGORY STANDINGS', `${reportScope} • OVERALL WINNERS EXCLUDED`);
          cursorY = 34;
        }
        pdf.setFont('helvetica', 'bold');
        pdf.setFontSize(10.5);
        pdf.setTextColor(180, 83, 9);
        pdf.text(`${division.toUpperCase()} • ${category.toUpperCase()}`, 14, cursorY);
        autoTable(pdf, {
          startY: cursorY + 4,
          head: [['Category Rank', 'Overall', 'Bib', 'Runner', 'Finish Time']],
          body: group
            .sort((a, b) => a.categoryRank! - b.categoryRank! || a.bibNumber.localeCompare(b.bibNumber, undefined, { numeric: true }))
            .map((result) => [
              `#${result.categoryRank}`,
              `#${result.overallRank ?? result.rank}`,
              result.bibNumber,
              runnerName(result),
              formatReportFinishTime(result),
            ]),
          styles: { fontSize: 8, cellPadding: 2.5, textColor: [40, 40, 40] },
          headStyles: { fillColor: [146, 64, 14], textColor: [255, 255, 255], fontStyle: 'bold' },
          alternateRowStyles: { fillColor: [255, 251, 235] },
          columnStyles: { 0: { halign: 'center', cellWidth: 28 }, 1: { halign: 'center', cellWidth: 19 }, 2: { halign: 'center', cellWidth: 28 }, 4: { halign: 'center', cellWidth: 28 } },
          margin: { left: 14, right: 14 },
        });
        cursorY = nextAutoTableY(pdf, cursorY, 10);
      });
  }

  const specialAgeAwardGroups = new Map<string, RunnerResult[]>();
  for (const result of finishers) {
    if (result.podiumIneligible) continue;
    for (const award of result.specialAgeAwards || []) {
      const key = `${runnerDivisionLabel(result.runnerProfile)}|||${award}`;
      const group = specialAgeAwardGroups.get(key) || [];
      group.push(result);
      specialAgeAwardGroups.set(key, group);
    }
  }
  if (specialAgeAwardGroups.size > 0) {
    pdf.addPage();
    header('SPECIAL AGE AWARDS', reportScope);
    cursorY = 34;
    Array.from(specialAgeAwardGroups.entries())
      .sort(([a], [b]) => a.localeCompare(b, undefined, { numeric: true }))
      .forEach(([key, group]) => {
        const [division, award] = key.split('|||');
        if (cursorY > 250) {
          pdf.addPage();
          header('SPECIAL AGE AWARDS', reportScope);
          cursorY = 34;
        }
        pdf.setFont('helvetica', 'bold');
        pdf.setFontSize(10.5);
        pdf.setTextColor(13, 148, 136);
        pdf.text(`${division.toUpperCase()} • ${award.toUpperCase()}`, 14, cursorY);
        autoTable(pdf, {
          startY: cursorY + 4,
          head: [['Award', 'Age', 'Bib', 'Runner', 'Finish Time']],
          body: group.map((result) => [award, String(result.runnerProfile?.age ?? '--'), result.bibNumber, runnerName(result), result.finishTime || '--']),
          styles: { fontSize: 8, cellPadding: 2.5, textColor: [40, 40, 40] },
          headStyles: { fillColor: [15, 118, 110], textColor: [255, 255, 255], fontStyle: 'bold' },
          alternateRowStyles: { fillColor: [240, 253, 250] },
          columnStyles: { 0: { cellWidth: 40 }, 1: { halign: 'center', cellWidth: 18 }, 2: { halign: 'center', cellWidth: 28 }, 4: { halign: 'center', cellWidth: 28 } },
          margin: { left: 14, right: 14 },
        });
        cursorY = nextAutoTableY(pdf, cursorY, 10);
      });
  }

  const femaleGroups = new Map<string, RunnerResult[]>();
  for (const result of finishers) {
    if (result.podiumIneligible) continue;
    if (result.runnerProfile?.gender !== 'female') continue;
    if (runnerEntryCategory(result.runnerProfile) !== 'solo') continue;
    const division = runnerDivisionLabel(result.runnerProfile);
    const group = femaleGroups.get(division) || [];
    group.push(result);
    femaleGroups.set(division, group);
  }

  if (femaleGroups.size > 0) {
    pdf.addPage();
    header('FEMALE OVERALL STANDINGS', reportScope);
    cursorY = 34;
    Array.from(femaleGroups.entries())
      .sort(([a], [b]) => a.localeCompare(b, undefined, { numeric: true }))
      .forEach(([division, group]) => {
        if (cursorY > 250) {
          pdf.addPage();
          header('FEMALE OVERALL STANDINGS', reportScope);
          cursorY = 34;
        }
        pdf.setFont('helvetica', 'bold');
        pdf.setFontSize(10.5);
        pdf.setTextColor(192, 38, 211);
        pdf.text(`${division.toUpperCase()} • FEMALE OVERALL`, 14, cursorY);
        const sorted = orderFemaleOverallResults(group, division, race);
        autoTable(pdf, {
          startY: cursorY + 4,
          head: [['Female Rank', 'Overall', 'Bib', 'Runner', 'Official Time']],
          body: sorted.map((result, index) => [
            `#${index + 1}`,
            `#${result.overallRank ?? result.rank}`,
            result.bibNumber,
            runnerName(result),
            formatReportFinishTime(result),
          ]),
          styles: { fontSize: 8, cellPadding: 2.5, textColor: [40, 40, 40] },
          headStyles: { fillColor: [162, 28, 175], textColor: [255, 255, 255], fontStyle: 'bold' },
          alternateRowStyles: { fillColor: [253, 244, 255] },
          columnStyles: { 0: { halign: 'center', cellWidth: 27 }, 1: { halign: 'center', cellWidth: 19 }, 2: { halign: 'center', cellWidth: 28 }, 4: { halign: 'center', cellWidth: 28 } },
          margin: { left: 14, right: 14 },
        });
        cursorY = nextAutoTableY(pdf, cursorY, 10);
      });
  }

  appendFooter(pdf);
  const distanceSuffix = distanceFilter ? `_${distanceFilter.replace(/[^a-zA-Z0-9_-]/g, '_')}` : '';
  pdf.save(`${sanitizedName}${distanceSuffix}_Official_Rankings.pdf`);
  return true;
}

function escapeCsvCell(value: string): string {
  const safe = /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
  return /[",\r\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}

export function buildRankingsCsv(
  results: RunnerResult[],
  options: { distanceFilter?: string; ageCategoryFilter?: string } = {},
): string {
  const finishers = results
    .filter((result) => {
      if (result.disqualified || (result.overallRank === undefined && result.rank === undefined)) return false;
      if (options.distanceFilter && result.runnerProfile?.distance !== options.distanceFilter) return false;
      if (options.ageCategoryFilter && result.categoryLabel !== options.ageCategoryFilter) return false;
      return true;
    })
    .sort((a, b) => {
      const divCmp = runnerDivisionLabel(a.runnerProfile).localeCompare(
        runnerDivisionLabel(b.runnerProfile),
        undefined,
        { numeric: true },
      );
      if (divCmp !== 0) return divCmp;
      if (options.ageCategoryFilter) {
        const catCmp = (a.categoryRank ?? Number.MAX_SAFE_INTEGER) - (b.categoryRank ?? Number.MAX_SAFE_INTEGER);
        if (catCmp !== 0) return catCmp;
      }
      return (a.overallRank ?? a.rank ?? Number.MAX_SAFE_INTEGER) - (b.overallRank ?? b.rank ?? Number.MAX_SAFE_INTEGER)
        || a.bibNumber.localeCompare(b.bibNumber, undefined, { numeric: true });
    });

  const header = [
    'Division',
    'Overall Rank',
    'Age Category',
    'Category Rank',
    'Bib',
    'Runner',
    'Gender',
    'Age',
    'Official Time',
    'Chip Time',
    'Gun Time',
    'Timing Method',
    'Special Age Awards',
    'Flags',
  ];

  const rows = finishers.map((result) => {
    const profile = result.runnerProfile;
    const flags: string[] = [];
    if (result.missingStartScan) flags.push('No Start Scan');
    if (result.missingIntermediateLabels?.length) flags.push(`Missed ${result.missingIntermediateLabels.join('/')}`);
    if (result.finishReviewRequired) flags.push('Review');
    return [
      runnerDivisionLabel(profile),
      String(result.overallRank ?? result.rank ?? ''),
      result.categoryLabel || '',
      result.categoryRank !== undefined ? String(result.categoryRank) : '',
      result.bibNumber,
      runnerName(result),
      profile && !profile.isFreeSlot ? profile.gender : '',
      profile && !profile.isFreeSlot && !profile.ageNotProvided ? String(profile.age) : '',
      result.finishTime || '',
      result.chipTime || '',
      result.gunTime || '',
      result.timingMethod || '',
      (result.specialAgeAwards || []).join(' | '),
      flags.join(' | '),
    ].map(escapeCsvCell).join(',');
  });

  return [header.map(escapeCsvCell).join(','), ...rows].join('\n');
}

export function downloadRankingsCsv(
  race: Pick<Race, 'name'>,
  results: RunnerResult[],
  options: { distanceFilter?: string; ageCategoryFilter?: string } = {},
): boolean {
  const csv = buildRankingsCsv(results, options);
  if (csv.split('\n').length <= 1) return false;
  const blob = new Blob([`\uFEFF${csv}`], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const sanitized = race.name.trim().replace(/[^a-zA-Z0-9_-]/g, '_') || 'Race';
  const suffix = [options.distanceFilter, options.ageCategoryFilter]
    .filter(Boolean)
    .map((part) => part!.replace(/[^a-zA-Z0-9_-]/g, '_'))
    .join('_');
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = `${sanitized}${suffix ? `_${suffix}` : ''}_Rankings.csv`;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  return true;
}
