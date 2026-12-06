// Types for the test that imports scripts/mutation-unmeasured.mjs. A syntax
// tree is Babel's, typed only as far as the script's callers hand it on.

/** A Stryker report (mutation-testing-report-schema), typed only as far as the script and its tests read it. */
export interface Report {
  files: Record<string, { source?: string | undefined; mutants: { location: { start: { line: number; column: number }; end: { line: number; column: number } }; [field: string]: unknown }[]; [field: string]: unknown }>;
  [field: string]: unknown;
}

export type Parse = (source: string) => { program: unknown };

/** An outermost `as` expression or enum with a site under it. Lines and columns from 1, as a report has them. */
export interface Hidden {
  line: number;
  column: number;
  endLine: number;
  endColumn: number;
  sites: number;
  text: string;
}

export interface Measured {
  files: { file: string; expressions: number; hidden: Hidden[] }[];
  expressions: number;
  sites: number;
}

/** What a run reads a report with and appends the job summary with, the disk's by default. */
export interface Io {
  read?: (file: string) => string;
  append?: (file: string, text: string) => void;
}

export declare const LEFT: number;
export declare class UnmeasuredError extends Error {}
export declare function loadParser(from?: string): Promise<Parse>;
export declare function unmeasured(source: string, parse: Parse): { expressions: number; hidden: Hidden[] };
export declare function treeSources(patterns: string[], root?: string): Record<string, string>;
export declare function measure(sources: Record<string, string>, parse: Parse): Measured;
export declare function verdict(measured: Measured, left?: number, report?: Report): { passed: boolean; lines: string[]; message: string };
export declare function main(argv: string[], io?: Io): Promise<number>;
