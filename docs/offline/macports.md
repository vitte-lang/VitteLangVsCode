# MacPorts overlay status

The Vitte MacPorts overlay is maintained in a separate repository. The current
compiler uses LLVM as its only native backend, so the overlay must be updated
and tested with LLVM 23.1.8 or newer before it can be treated as compatible.
The older port metadata in this repository still describes the former backend.

For a local source build, install LLVM and Apple's Command Line Tools, then
follow the compiler repository's current source-install instructions.
