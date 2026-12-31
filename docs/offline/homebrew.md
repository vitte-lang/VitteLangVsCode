# Homebrew tap status

The Homebrew tap is maintained outside this checkout. The current Vitte compiler
uses LLVM as its only native backend, so the tap must pin LLVM 23.1.8 or newer
and build the updated compiler before it can be treated as compatible. The
older formula metadata in this repository still describes the former backend.

For a local source build, install LLVM and the host build tools, then follow
the compiler repository's current source-install instructions.
