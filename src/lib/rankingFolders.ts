import { Race, RunnerResult } from '../types';
import { entryCategoryLabels, isUnnamedFreeSlot, runnerEntryCategory } from './raceEntry';
import { orderFemaleOverallResults } from './timing';

export interface RankingSubcategory {
  id: string;
  label: string;
  ranking: 'overall' | 'male-overall' | 'female-overall' | 'age' | 'special';
  results: RunnerResult[];
  ranks?: Record<string, number>;
}

export interface RankingFolder {
  distance: string;
  finisherCount: number;
  subcategories: RankingSubcategory[];
}

function buildRankedBibMap(
  ordered: RunnerResult[],
  preserveTie: (prev: RunnerResult, curr: RunnerResult) => boolean,
): Record<string, number> {
  const ranks: Record<string, number> = {};
  let currentRank = 0;
  ordered.forEach((result, index) => {
    const prev = ordered[index - 1];
    currentRank = prev && preserveTie(prev, result) ? currentRank : index + 1;
    ranks[result.bibNumber] = currentRank;
  });
  return ranks;
}

export function groupRankingFolders(
  results: RunnerResult[],
  search = '',
  race?: Pick<Race, 'femaleOverallRankOverrides'>,
): RankingFolder[] {
  const term = search.trim().toLowerCase().replace(/^#/, '');

  // Pre-compute 1-based Male Overall and Female Overall ranks per distance before applying search,
  // so filtering by name/bib preserves each runner's true gender-overall position.
  const soloByDistance = new Map<string, RunnerResult[]>();
  for (const result of results) {
    if (result.rank === undefined || result.podiumIneligible) continue;
    const runner = result.runnerProfile;
    if (!runner || runnerEntryCategory(runner) !== 'solo') continue;
    const distance = runner.distance || 'Unknown';
    const list = soloByDistance.get(distance) ?? [];
    list.push(result);
    soloByDistance.set(distance, list);
  }

  const maleRanksByDistance = new Map<string, Record<string, number>>();
  const femaleRanksByDistance = new Map<string, Record<string, number>>();
  const rankValue = (r: RunnerResult) => r.overallRank ?? r.rank!;
  const sameRank = (prev: RunnerResult, curr: RunnerResult) => rankValue(prev) === rankValue(curr);

  for (const [distance, soloList] of soloByDistance.entries()) {
    const maleOrdered = soloList
      .filter((r) => r.runnerProfile?.gender === 'male')
      .sort((a, b) => rankValue(a) - rankValue(b) || a.bibNumber.localeCompare(b.bibNumber));
    if (maleOrdered.length > 0) {
      maleRanksByDistance.set(distance, buildRankedBibMap(maleOrdered, sameRank));
    }

    const division = `${distance} Solo`;
    const hasFemaleOverrides = Boolean(race?.femaleOverallRankOverrides?.[division]?.length);
    const femaleOrdered = orderFemaleOverallResults(soloList, division, race);
    if (femaleOrdered.length > 0) {
      femaleRanksByDistance.set(
        distance,
        buildRankedBibMap(femaleOrdered, (prev, curr) => !hasFemaleOverrides && sameRank(prev, curr)),
      );
    }
  }

  const sourceOrder = new Map<string, number>();
  results.forEach((r, idx) => sourceOrder.set(r.bibNumber, idx));

  const folders = new Map<string, RankingFolder>();
  for (const result of results) {
    const isPodiumIneligibleFinisher = Boolean(result.podiumIneligible && result.finishTime && !result.disqualified);
    if (result.rank === undefined && !isPodiumIneligibleFinisher) continue;
    const runner = result.runnerProfile;
    if (term) {
      const searchableValues = [result.bibNumber, `Bib ${result.bibNumber}`];
      if (runner && !isUnnamedFreeSlot(runner)) {
        searchableValues.push(runner.fullName, ...(runner.teamMembers || []));
      }
      if (!searchableValues.some((value) => value.toLowerCase().includes(term))) continue;
    }
    const distance = runner?.distance || 'Unknown';
    const entry = runnerEntryCategory(runner);
    const divisionId = entry;
    const divisionLabel = entryCategoryLabels[entry];
    let folder = folders.get(distance);
    if (!folder) {
      folder = { distance, finisherCount: 0, subcategories: [] };
      folders.set(distance, folder);
    }
    folder.finisherCount += 1;

    const addResult = (
      id: string,
      label: string,
      ranking: RankingSubcategory['ranking'],
      ranks?: Record<string, number>,
    ) => {
      let category = folder.subcategories.find((item) => item.id === id);
      if (!category) {
        category = { id, label, ranking, results: [], ...(ranks ? { ranks } : {}) };
        folder.subcategories.push(category);
      }
      category.results.push(result);
    };
    addResult(divisionId, `${divisionLabel} rankings`, 'overall');
    if (entry === 'solo' && !result.podiumIneligible) {
      if (runner?.gender === 'male') {
        addResult(
          'solo-male-overall',
          `${divisionLabel} · Overall Male`,
          'male-overall',
          maleRanksByDistance.get(distance),
        );
      } else if (runner?.gender === 'female') {
        addResult(
          'solo-female-overall',
          `${divisionLabel} · Overall Female`,
          'female-overall',
          femaleRanksByDistance.get(distance),
        );
      }
    }
    // Only use official age places; team divisions and podium-ineligible runners do not qualify for Solo age-category rankings.
    if (entry === 'solo' && !result.podiumIneligible && result.categoryRank !== undefined && result.categoryLabel) {
      addResult(`${divisionId}-age-${result.categoryLabel}`, `${divisionLabel} · ${result.categoryLabel}`, 'age');
    }
    if (entry === 'solo' && !result.podiumIneligible) {
      for (const award of result.specialAgeAwards || []) {
        addResult(`${divisionId}-special-${award}`, `${divisionLabel} · ${award}`, 'special');
      }
    }
  }

  for (const folder of folders.values()) {
    folder.subcategories.sort((a, b) => {
      if (a.ranking !== b.ranking) {
        const order: Record<RankingSubcategory['ranking'], number> = {
          overall: 0,
          'male-overall': 1,
          'female-overall': 2,
          age: 3,
          special: 4,
        };
        return order[a.ranking] - order[b.ranking];
      }
      return a.label.localeCompare(b.label, undefined, { numeric: true });
    });
    for (const category of folder.subcategories) {
      if (category.ranking === 'female-overall') {
        const ordered = orderFemaleOverallResults(category.results, `${folder.distance} Solo`, race);
        if (ordered.length === category.results.length) {
          category.results = ordered;
          continue;
        }
      }
      if (category.ranking === 'overall') {
        category.results.sort((a, b) => {
          if (a.finishSeconds !== undefined && b.finishSeconds !== undefined && a.finishSeconds !== b.finishSeconds) {
            return a.finishSeconds - b.finishSeconds;
          }
          if (!a.podiumIneligible && !b.podiumIneligible) {
            const ra = a.overallRank ?? a.rank ?? Number.MAX_SAFE_INTEGER;
            const rb = b.overallRank ?? b.rank ?? Number.MAX_SAFE_INTEGER;
            if (ra !== rb) return ra - rb;
          }
          return (sourceOrder.get(a.bibNumber) ?? 0) - (sourceOrder.get(b.bibNumber) ?? 0)
            || a.bibNumber.localeCompare(b.bibNumber);
        });
        continue;
      }
      const rank = (result: RunnerResult) => {
        if (category.ranks?.[result.bibNumber] !== undefined) return category.ranks[result.bibNumber];
        return category.ranking === 'age'
          ? result.categoryRank!
          : category.ranking === 'special'
            ? 1
            : (result.overallRank ?? result.rank!);
      };
      category.results.sort((a, b) => rank(a) - rank(b) || a.bibNumber.localeCompare(b.bibNumber));
    }
  }
  return [...folders.values()].sort((a, b) => a.distance.localeCompare(b.distance, undefined, { numeric: true }));
}
