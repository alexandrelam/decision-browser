// Shapes shared across the decision modules: what the browser tools return, what a
// page observation holds, and what the Decisions API is asked and answers.

/** Arguments to a browser tool. */
export type ToolArgs = Record<string, unknown>;

/** One content block of a tool result. Only text blocks are ever read here. */
export interface ContentBlock {
  type: string;
  text?: string | undefined;
}

/** An MCP CallToolResult, as far as this code reads it. */
export interface ToolResult {
  capture_warning?: string;
  snapshot_ms?: number;
  content?: ContentBlock[] | undefined;
  isError?: boolean | undefined;
}

/** Session-bound browser operations, also injectable for tests. */
export type CallTool = (name: string, args: ToolArgs) => Promise<ToolResult | string>;

/** One tool call planned for an operation: [tool name, its arguments]. */
export type PlannedCall = [string, ToolArgs];

/** One option of a select or listbox. */
export interface RowOption {
  value: string;
  label: string;
  selected: boolean;
}

/** A tri-state attribute: a boolean when the page said true/false, else the raw text. */
export type Flag = boolean | string | undefined;

/** One interactive element of an observed page. */
export interface Row {
  placeholder?: string;
  multiline?: boolean;
  valueKnown?: boolean;
  ref: string;
  role: string;
  name: string;
  indent: number;
  href: string;
  src?: string;
  value: string;
  type: string;
  section: string;
  popup?: string | undefined;
  menu?: string[] | undefined;
  expanded?: Flag;
  checked?: Flag;
  selected?: Flag;
  disabled?: boolean;
  required?: boolean;
  /** A field that shows a value but does not take typing. */
  readonly?: boolean;
  options: RowOption[] | null;
  /** Whether the element is on screen. Only a browser_snapshot observation knows. */
  inView?: boolean | undefined;
  /** The page-map region it sits in, when the observation asked for a map. */
  region?: string | undefined;
}

/** One region of the page map, as browser_snapshot sends it (content.ts buildPageMap). */
export interface PageRegion {
  id: string;
  parent: string | null;
  kind: string;
  name: string;
  /** Rendered text the region holds itself, not counting its child regions. */
  text: string;
  /** Text in the DOM but not rendered: collapsed panels, closed tabs. */
  hidden?: string | undefined;
  y?: number | undefined;
  inView?: boolean | undefined;
}

/** Scroll position of the page, from browser_snapshot. */
export interface ScrollState {
  y: number;
  height: number;
  viewport: number;
}

/** One look at a tab. */
export interface Observation {
  busy?: boolean;
  visibleText?: string;
  url: string;
  title: string;
  rows: Row[];
  allRows: Row[];
  truncated: boolean;
  excerpt: string;
  scroll?: ScrollState | null;
  /** The whole page as regions, when the observation asked for a map. */
  regions?: PageRegion[] | undefined;
  /** The map hit its size cap, so some of the page's text is missing from it. */
  mapTruncated?: boolean | undefined;
}

/** An observation, or why one could not be taken. */
export type ObservationResult = Observation | { error: string };

/** A question in the Decisions API's shape. */
export const extractionTypes = ["extract_text", "extract_number", "extract_date", "multi_extract_text"] as const;
export type ExtractionType = (typeof extractionTypes)[number];
export function isExtraction(q: { type: string }) {
  return extractionTypes.some((t) => t === q.type);
}
export type ExtractedValue = string | number | string[] | null;
export interface ExtractionAnswer {
  error?: string;
  value?: ExtractedValue;
  p_null?: number;
  confidences?: number[];
}
export interface DecisionQuestion {
  type: ExtractionType | "noul" | "choice" | "score";
  instructions: string;
  criteria?: Record<string, string> | string[];
}

export type DecisionQuestions = Record<string, DecisionQuestion>;

/**
 * A normalized answer. Extraction confidence is optional.
 * Which of the other fields are set depends on `type`.
 */
export interface Answer extends ExtractionAnswer {
  type: string;
  raw?: unknown;
  confidence?: number;
  noul?: number;
  choice?: string;
  score?: number;
  probabilities?: Record<string, number>;
  legend?: Record<string, string>;
}

export type Answers = Record<string, Answer>;

/** Usage as the provider reports it, with `cost` always a number. */
export interface DecisionUsage {
  cost: number;
  input_tokens?: number;
  prompt_tokens?: number;
  [key: string]: unknown;
}

export interface DecideResult {
  answers: Answers;
  usage: DecisionUsage;
  model: string | null;
  ms: number;
  raw?: unknown;
}

export interface ClientTotals {
  requests: number;
  input_tokens: number;
  cost_usd: number;
  budget_usd: number;
  resolved_model: string | null;
  extraction_model?: string;
}

/** Asks the model one set of questions about one state. */
export type Decide = (
  state: unknown,
  questions: DecisionQuestions,
  opts?: { signal?: AbortSignal },
) => Promise<DecideResult>;

export interface DecisionClient {
  decide: Decide;
  readonly totals: ClientTotals;
}

/** The resolved decision configuration (see config.ts). */
export interface DecisionConfig {
  provider: string;
  apiKey: string;
  baseUrl: string;
  model: string;
  extractionModel?: string;
  maxSteps: number;
  maxMs: number;
  minConfidence: number;
  maxRows: number;
  budgetUsd: number;
  sensitiveThreshold: number;
  /** null means no allowlist; an empty array permits nothing. */
  allowedDomains: string[] | null;
  blockedDomains: string[];
  tracesDir: string;
  /** Regions kept per exploration round besides the clearly relevant ones. */
  exploreBeam?: number | undefined;
  /** Most score-and-expand rounds one exploration may take. */
  exploreMaxRounds?: number | undefined;
  /** Page text read in one request; a page longer than this is explored. */
  exploreLeafChars?: number | undefined;
}

/** When a long page is explored region by region instead of read in one shot. */
export type ExploreMode = "auto" | "always" | "never";

/** A page question supplied by the caller. */
export interface PageQuestion {
  key: string;
  type: ExtractionType | "yes_no" | "choice" | "score" | "count";
  role?: string | undefined;
  question?: string | undefined;
  yes?: string | undefined;
  no?: string | undefined;
  options?: Record<string, string> | undefined;
  scale?: string[] | undefined;
}

/** One answer compacted for the caller to read. */
export interface CompactAnswer extends ExtractionAnswer {
  method?: "observed_elements";
  scope?: "current_snapshot";
  truncated?: boolean;
  fallback?: "extract_text";
  warning?: string;
  yes?: number;
  choice?: string | undefined;
  p?: number;
  runner_up?: { choice: string; p: number };
  score?: number;
  label?: string;
  confidence?: number;
  evidence?: string;
}
