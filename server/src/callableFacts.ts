export interface CallableSignatureFact {
  name: string;
  parameters: readonly string[];
  returnType: string;
  documentation: string;
}

/** This frontend has no standalone callable builtins; printn/println are parser statements. */
export const COMPILER_BUILTINS: readonly CallableSignatureFact[] = [];
