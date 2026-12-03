/** Formatter simple de tablas y KV para la CLI (sin dependencias). */

export function print_table(headers: string[], rows: string[][]): void {
  const widths = headers.map((h, i) =>
    Math.max(h.length, ...rows.map((r) => (r[i] ?? "").length)),
  );
  const line = (cells: string[]) =>
    cells.map((c, i) => (c ?? "").padEnd(widths[i] ?? 0)).join("  ");
  console.log(line(headers));
  console.log(widths.map((w) => "-".repeat(w)).join("  "));
  for (const row of rows) console.log(line(row));
}

export function print_kv(title: string, entries: Record<string, string>): void {
  console.log(title);
  for (const [key, value] of Object.entries(entries)) {
    console.log(`  ${key.padEnd(16)} ${value}`);
  }
}
