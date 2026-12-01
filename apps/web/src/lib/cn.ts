/**
 * A small class name joiner.
 *
 * The components Chyme borrows from the free component libraries expect a
 * `cn` helper. Chyme keeps its own so the application does not grow a
 * dependency for a dozen lines of code.
 */

type ClassValue = string | number | null | undefined | false | ClassValue[];

/**
 * cn joins class names, dropping the ones that are not there.
 */
export function cn(...values: ClassValue[]): string {
  const classes: string[] = [];

  for (const value of values) {
    if (!value) {
      continue;
    }
    if (Array.isArray(value)) {
      const joined = cn(...value);
      if (joined) {
        classes.push(joined);
      }
      continue;
    }
    classes.push(String(value));
  }

  return classes.join(' ');
}
