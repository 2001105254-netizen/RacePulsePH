export interface PersonNameParts {
  firstName: string;
  middleInitial: string;
  lastName: string;
}

export type PersonNameValidationResult =
  | {
      ok: true;
      firstName: string;
      middleInitial: string;
      lastName: string;
      fullName: string;
    }
  | {
      ok: false;
      field: keyof PersonNameParts;
      error: string;
    };

const MIDDLE_INITIAL_PATTERN = /^\p{L}{1,2}\.?$/u;
const SINGLE_SURNAME_PARTICLES = new Set([
  'de',
  'del',
  'dela',
  'dos',
  'san',
  'santa',
  'sta',
  'santo',
  'van',
  'von',
  'la',
  'los',
  'las',
]);
const TWO_WORD_SURNAME_PARTICLES = new Set(['de la', 'de los', 'de las', 'de san']);

export function normalizeNamePart(value: string): string {
  return value.trim().replace(/\s+/g, ' ');
}

export function isValidMiddleInitialInput(value: string): boolean {
  const compact = value.trim().replace(/\.+$/, '');
  if (!compact) return value.trim() === '';
  return /^\p{L}{1,2}$/u.test(compact);
}

export function normalizeMiddleInitial(value: string): string {
  const trimmed = value.trim();
  if (!trimmed) return '';
  const letters = trimmed.replace(/\.+$/, '');
  if (!/^\p{L}{1,2}$/u.test(letters)) return trimmed.toUpperCase();
  return `${letters.toLocaleUpperCase()}.`;
}

export function formatFullName(
  parts: Partial<PersonNameParts>,
  options?: { uppercase?: boolean },
): string {
  const first = normalizeNamePart(parts.firstName || '');
  const middle = normalizeMiddleInitial(parts.middleInitial || '');
  const last = normalizeNamePart(parts.lastName || '');
  const joined = [first, middle, last].filter(Boolean).join(' ');
  return options?.uppercase ? joined.toLocaleUpperCase() : joined;
}

export function validatePersonNameParts(
  parts: Partial<PersonNameParts>,
  options?: { uppercase?: boolean },
): PersonNameValidationResult {
  const rawFirst = normalizeNamePart(parts.firstName || '');
  const rawMiddle = (parts.middleInitial || '').trim();
  const rawLast = normalizeNamePart(parts.lastName || '');

  if (!rawFirst) {
    return { ok: false, field: 'firstName', error: 'Enter your first name.' };
  }
  if (rawFirst.length > 50) {
    return { ok: false, field: 'firstName', error: 'First name must be 50 characters or fewer.' };
  }
  if (rawMiddle && !isValidMiddleInitialInput(rawMiddle)) {
    return {
      ok: false,
      field: 'middleInitial',
      error: 'Middle initial must be 1 or 2 letters, or left blank.',
    };
  }
  if (!rawLast) {
    return { ok: false, field: 'lastName', error: 'Enter your last name.' };
  }
  if (rawLast.length > 50) {
    return { ok: false, field: 'lastName', error: 'Last name must be 50 characters or fewer.' };
  }

  const firstName = options?.uppercase ? rawFirst.toLocaleUpperCase() : rawFirst;
  const middleInitial = normalizeMiddleInitial(rawMiddle);
  const lastName = options?.uppercase ? rawLast.toLocaleUpperCase() : rawLast;
  const fullName = formatFullName({ firstName, middleInitial, lastName }, options);

  if (fullName.length > 100) {
    return {
      ok: false,
      field: 'lastName',
      error: 'Combined full name must be 100 characters or fewer.',
    };
  }

  return { ok: true, firstName, middleInitial, lastName, fullName };
}

function particleKey(token: string): string {
  return token.toLowerCase().replace(/\.+$/, '');
}

export function splitLegacyFullName(
  fullName?: string,
  explicit?: Partial<PersonNameParts>,
): PersonNameParts {
  const explicitFirst = normalizeNamePart(explicit?.firstName || '');
  const explicitLast = normalizeNamePart(explicit?.lastName || '');
  const explicitMiddle = (explicit?.middleInitial || '').trim();

  if (explicitFirst || explicitLast) {
    return {
      firstName: explicitFirst,
      middleInitial: explicitMiddle
        ? isValidMiddleInitialInput(explicitMiddle)
          ? normalizeMiddleInitial(explicitMiddle)
          : normalizeNamePart(explicitMiddle)
        : '',
      lastName: explicitLast,
    };
  }

  const normalized = normalizeNamePart(fullName || '');
  if (!normalized) return { firstName: '', middleInitial: '', lastName: '' };

  const tokens = normalized.split(' ');
  if (tokens.length === 1) {
    return { firstName: tokens[0], middleInitial: '', lastName: '' };
  }
  if (tokens.length === 2) {
    return { firstName: tokens[0], middleInitial: '', lastName: tokens[1] };
  }

  // Prefer dotted 1-2 letter middle initials (e.g. "A." or "Ma."), then bare 1-letter initials.
  let miIndex = -1;
  for (let i = 1; i < tokens.length - 1; i += 1) {
    if (MIDDLE_INITIAL_PATTERN.test(tokens[i]) && tokens[i].endsWith('.')) {
      miIndex = i;
      break;
    }
  }
  if (miIndex === -1) {
    for (let i = 1; i < tokens.length - 1; i += 1) {
      if (/^\p{L}$/u.test(tokens[i])) {
        miIndex = i;
        break;
      }
    }
  }

  if (miIndex !== -1) {
    return {
      firstName: tokens.slice(0, miIndex).join(' '),
      middleInitial: normalizeMiddleInitial(tokens[miIndex]),
      lastName: tokens.slice(miIndex + 1).join(' '),
    };
  }

  let lastStart = tokens.length - 1;
  if (tokens.length >= 4) {
    const twoWord = `${particleKey(tokens[tokens.length - 3])} ${particleKey(tokens[tokens.length - 2])}`;
    if (TWO_WORD_SURNAME_PARTICLES.has(twoWord)) {
      lastStart = tokens.length - 3;
    }
  }
  if (lastStart === tokens.length - 1 && tokens.length >= 3) {
    const oneWord = particleKey(tokens[tokens.length - 2]);
    if (SINGLE_SURNAME_PARTICLES.has(oneWord)) {
      lastStart = tokens.length - 2;
    }
  }

  return {
    firstName: tokens.slice(0, lastStart).join(' '),
    middleInitial: '',
    lastName: tokens.slice(lastStart).join(' '),
  };
}
