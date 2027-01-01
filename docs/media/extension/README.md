# Vitte Studio demo production

`vitte-studio-demo.mp4` is a short, English-language tour of the Vitte Language Support extension in a real VS Code 1.151.1 instance. The recording uses the locally packaged VSIX in an isolated profile and the Vitte CLI 2.1_01.2026. It is not a Marketplace publication or a claim that every LSP feature is complete.

## Verified scope

The recorded demo shows syntax coloring, contextual completion, hover, compiler diagnostics, local definition navigation, a local symbol rename, full-document formatting, Check/Build/Run and offline documentation. Completion, hover, diagnostics, navigation, rename and formatting are partial capabilities; consult the capability matrix in the main README for their limits. The demo does not show Test Explorer, debugging, global-exhaustive references, or unsupported type hierarchy.

The current `.vsix` manifest identity is `vitte-lang.vitte-lang`; the existing published listing mentioned in the main README has a different identity. The video therefore demonstrates installation of the local VSIX and does not direct viewers to a Marketplace listing that may not contain this package.

## Regenerate

Dependencies on macOS: FFmpeg with AVFoundation, ImageMagick, the built-in `say` speech synthesizer, and the installed Vitte CLI. The capture device is selected with `VITTE_CAPTURE_DEVICE` (default `2:none` on this Mac); list devices with `ffmpeg -f avfoundation -list_devices true -i ''`. Windows and Linux capture devices are not validated by these scripts.

1. Open a clean, trusted VS Code window with the extension installed. Keep only the demo `.vit` workspace visible, use a 16:10 or 16:9 screen, and enter full-screen mode. Do not record the normal desktop or unrelated windows.
2. Generate the title art and local narration:

   ```sh
   ./docs/media/extension/scripts/generate-assets.sh
   ./docs/media/extension/scripts/generate-narration.sh
   ```

3. Start the fixed-duration screen capture, then follow `timeline.en.md` in the same VS Code window:

   ```sh
   ./docs/media/extension/scripts/record-demo.sh docs/media/extension/video/raw-capture.mp4 230
   ```

   Keep the isolated Vitte workspace in the foreground until capture ends. The capture script writes video only (`:none` audio input). The narration is generated locally and does not record system audio.

4. Render and validate the H.264/AAC MP4, embedded subtitle track, sidecar captions and small GIF preview:

   ```sh
   ./docs/media/extension/scripts/render-demo.sh
   ./docs/media/extension/scripts/validate-demo.sh
   ```

Raw capture and generated narration are kept under the ignored `video/` directory. The final MP4, thumbnail, caption files, source narration and scripts are retained in the repository. Scripts refuse to overwrite a raw capture unless `--force` is supplied.

## Capture hygiene

The recorded window uses a temporary workspace named `vitte-studio-demo-workspace`, an English VS Code UI, and a local compiler path configured outside the source file. Review the rendered frames before sharing. The capture is scaled with side padding to 1920 × 1080 so the 16:10 desktop is not stretched. No credentials, account names, personal paths, notifications, or other desktop windows belong in the video.
