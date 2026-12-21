import {
  COMPILER_BOOL_LITERALS,
  COMPILER_BRACKETS,
  COMPILER_KEYWORDS,
  COMPILER_NIL_LITERALS,
  COMPILER_OPERATORS,
  COMPILER_PRIMITIVE_TYPES,
  COMPILER_RESERVED_ONLY_KEYWORDS,
} from "./generated/vitteLanguageFacts.js";

/** Compiler-derived vocabulary generated from syntax/keywords.txt and grammar.ebnf. */
export const KEYWORDS = COMPILER_KEYWORDS;
export const DECL_KEYWORDS = ["const", "extern", "mut", "proc", "struct"] as const;
export const CONTEXTUAL_KEYWORDS = [] as const;
export const DEPRECATED_KEYWORDS = [] as const;
export const RESERVED_ONLY_KEYWORDS = COMPILER_RESERVED_ONLY_KEYWORDS;
export const BOOL_LITERALS = COMPILER_BOOL_LITERALS;
export const NIL_LITERALS = COMPILER_NIL_LITERALS;
export const PRIMITIVE_TYPES = COMPILER_PRIMITIVE_TYPES;
export const BUILTIN_FUNCTIONS = [] as const;
export const OPERATORS = COMPILER_OPERATORS;
export const BRACKETS = COMPILER_BRACKETS;

export type Keyword = typeof KEYWORDS[number];
export type PrimitiveType = typeof PRIMITIVE_TYPES[number];
export type BoolLiteral = typeof BOOL_LITERALS[number];

export const KEYWORD_SET: ReadonlySet<string> = new Set(KEYWORDS);
export const DECL_KEYWORD_SET: ReadonlySet<string> = new Set(DECL_KEYWORDS);
export const CONTEXTUAL_KEYWORD_SET: ReadonlySet<string> = new Set(CONTEXTUAL_KEYWORDS);
export const BOOL_LITERAL_SET: ReadonlySet<string> = new Set(BOOL_LITERALS);
export const NIL_LITERAL_SET: ReadonlySet<string> = new Set(NIL_LITERALS);
export const PRIMITIVE_TYPE_SET: ReadonlySet<string> = new Set(PRIMITIVE_TYPES);
export const BUILTIN_FUNCTION_SET: ReadonlySet<string> = new Set(BUILTIN_FUNCTIONS);
export const OPERATOR_SET: ReadonlySet<string> = new Set(OPERATORS);
export const BRACKET_SET: ReadonlySet<string> = new Set(BRACKETS);
export const RESERVED_WORDS: ReadonlySet<string> = new Set([
  ...KEYWORDS,
  ...RESERVED_ONLY_KEYWORDS,
  ...BOOL_LITERALS,
  ...NIL_LITERALS,
  ...PRIMITIVE_TYPES,
]);

const NUMBER_SOURCE = "(?:0[xX][0-9A-Fa-f]+|0[bB][01]+|0[oO][0-7]+|[0-9]+\\.[0-9]+(?:[eE][+-]?[0-9]+)?|[0-9]+(?:[eE][+-]?[0-9]+)?)";
export const NUMBER_PATTERN = new RegExp(`(?<![\\w])${NUMBER_SOURCE}(?![\\w])`, "g");

export function isIdentifierStart(ch: string): boolean {
  return /[A-Za-z_]/.test(ch);
}

export function isIdentifierPart(ch: string): boolean {
  return /[A-Za-z0-9_]/.test(ch);
}

export function isKeyword(value: string): boolean {
  return KEYWORD_SET.has(value);
}

export function isContextualKeyword(value: string): boolean {
  return CONTEXTUAL_KEYWORD_SET.has(value);
}

export function isBoolLiteral(value: string): boolean {
  return BOOL_LITERAL_SET.has(value);
}

export function isNilLiteral(value: string): boolean {
  return NIL_LITERAL_SET.has(value);
}

export function isPrimitiveType(value: string): boolean {
  return PRIMITIVE_TYPE_SET.has(value);
}

export function isReserved(value: string): boolean {
  return RESERVED_WORDS.has(value);
}

export type TokenKind = "keyword" | "reservedKeyword" | "contextualKeyword" | "type" | "bool" | "nil" | "operator" | "bracket" | "identifier";

export function classifyWord(value: string): TokenKind {
  if (isKeyword(value)) return "keyword";
  if (RESERVED_ONLY_KEYWORDS.includes(value as typeof RESERVED_ONLY_KEYWORDS[number])) return "reservedKeyword";
  if (isContextualKeyword(value)) return "contextualKeyword";
  if (isPrimitiveType(value)) return "type";
  if (isBoolLiteral(value)) return "bool";
  if (isNilLiteral(value)) return "nil";
  if (OPERATOR_SET.has(value)) return "operator";
  if (BRACKET_SET.has(value)) return "bracket";
  return "identifier";
}

export function scanIdentifierAt(text: string, offset: number): { start: number; end: number } | null {
  if (offset < 0 || offset >= text.length) return null;
  let start = offset;
  let end = offset;
  while (start > 0 && isIdentifierPart(text[start - 1])) start--;
  while (end < text.length && isIdentifierPart(text[end])) end++;
  if (start === end || !isIdentifierStart(text[start])) return null;
  return { start, end };
}

export function suggestCompletions(prefix: string): string[] {
  const startsWith = (value: string): boolean => value.startsWith(prefix);
  return [...KEYWORDS, ...PRIMITIVE_TYPES, ...BOOL_LITERALS, ...NIL_LITERALS].filter(startsWith);
}

export const LanguageFacts = {
  KEYWORDS,
  DECL_KEYWORDS,
  CONTEXTUAL_KEYWORDS,
  DEPRECATED_KEYWORDS,
  RESERVED_ONLY_KEYWORDS,
  BOOL_LITERALS,
  NIL_LITERALS,
  PRIMITIVE_TYPES,
  BUILTIN_FUNCTIONS,
  OPERATORS,
  BRACKETS,
  isKeyword,
  isContextualKeyword,
  isBoolLiteral,
  isNilLiteral,
  isPrimitiveType,
  isReserved,
  classifyWord,
  suggestCompletions,
  scanIdentifierAt,
} as const;

export default LanguageFacts;
