import { RESERVED_ONLY_KEYWORDS, type Keyword } from "./languageFacts.js";

export interface KeywordDocumentation {
  summary: string;
  compilerStatus: "implemented" | "reserved-only";
}

const SUPPORTED_DOCUMENTATION: Partial<Record<Keyword, string>> = {
  and: "Logical conjunction operator.",
  as: "Introduces a type conversion expression.",
  break: "Exits the innermost active loop.",
  const: "Declares an immutable binding or module-level constant.",
  continue: "Skips to the next iteration of the active loop.",
  elif: "Adds a conditional branch after an if block.",
  else: "Introduces the fallback branch of an if statement.",
  extern: "Declares a procedure implemented outside the current Vitte source unit.",
  for: "Iterates over an integer range written as `start..end`.",
  if: "Starts an indentation-delimited conditional block.",
  in: "Separates a for-loop variable from the range bounds.",
  mut: "Declares a mutable binding.",
  not: "Logical negation operator.",
  or: "Logical disjunction operator.",
  println: "Writes one expression and appends a newline.",
  printn: "Writes one expression without appending a newline.",
  proc: "Declares a procedure with typed parameters and an optional return type.",
  return: "Returns from the current procedure, optionally with a value.",
  struct: "Declares a structure with indentation-delimited fields; one type parameter is supported.",
  while: "Repeats an indentation-delimited block while its condition is true.",
};

export function getKeywordDocumentation(word: string): KeywordDocumentation | undefined {
  const summary = SUPPORTED_DOCUMENTATION[word as Keyword];
  if (summary) return { summary, compilerStatus: "implemented" };
  if (RESERVED_ONLY_KEYWORDS.includes(word as typeof RESERVED_ONLY_KEYWORDS[number])) {
    return {
      summary: "The compiler lexer reserves this word, but the current parser grammar defines no syntax for it.",
      compilerStatus: "reserved-only",
    };
  }
  return undefined;
}

export function keywordDocumentationMarkdown(word: string): string | undefined {
  const documentation = getKeywordDocumentation(word);
  if (!documentation) return undefined;
  const status = documentation.compilerStatus === "implemented"
    ? "Implemented by the current compiler grammar."
    : "Reserved by the lexer only; not a supported language construct.";
  return `**${word}** — ${documentation.summary}\n\n**Compiler status:** ${status}`;
}
