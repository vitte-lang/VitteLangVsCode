# Vitte Studio demo timeline

Target runtime: about 2 minutes 50 seconds. The actual generated voice and final MP4 durations are checked by `validate-demo.sh`.

| Time | Segment | Real VS Code action | On-screen title |
| --- | --- | --- | --- |
| 00:00–00:07 | Introduction | Intro card with the official Vitte logo | Vitte Studio · Vitte in VS Code |
| 00:07–00:16 | Opening | Installed extension status and healthy language server | Real VS Code · Local Vitte CLI |
| 00:16–00:35 | Installation | Extensions view; show the installed Vitte Language Support VSIX and compiler status | Install the VSIX · Select your compiler |
| 00:35–00:51 | Open a source file | `main.vit`; show syntax colors and indentation | Open a `.vit` file |
| 00:51–01:10 | Completion and hover | Trigger completion on a local name, then hover a declaration | Contextual completion · Hover |
| 01:10–01:27 | Diagnostics | Make the second `add` argument a string, show diagnostic, restore and run Check | Compiler-backed diagnostics |
| 01:27–01:42 | Definition and rename | F12 on the call, then F2 and accept the previewed local rename | Navigate · Rename with preview |
| 01:42–01:53 | Formatting | Introduce spacing differences, run Vitte: Format Document | Compiler-owned formatter |
| 01:53–02:09 | Build and run | Vitte Build, then Vitte Run; show the actual output | Build · Run |
| 02:09–02:22 | Documentation and palette | Open Vitte: Search Offline Docs, then show Check/Build/Run commands | Documentation · Command Palette |
| 02:22–02:47 | Project status | Show compiler selection, language-server health, project health and Vitte commands | Status · Project health · Capabilities |
| 02:47–02:54 | Closing | Outro card and official site | https://vitte-lang.org/ |

Use the ordering above while `record-demo.sh` runs. The intro and outro replace the first and last seven seconds of the screen capture during rendering. Keep the workspace in front of VS Code for the rest of the capture.
