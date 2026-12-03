/** A number typed in a text field: NaN while it is empty or unfinished ("-", "1."), so the field can show what is being typed. A comma counts as a point. */
export const parseNumberText = (t: string): number => {
  const s = t.trim().replace(',', '.');
  return /^-?\d+(\.\d+)?$/.test(s) ? Number(s) : NaN;
};
/** The text a field starts with. */
export const numberText = (n: number): string => String(n);
