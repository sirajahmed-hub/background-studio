Background Studio - desktop app for Windows 10 and 11
=====================================================

Start:  double-click BackgroundStudio.exe (keep it inside this folder: it needs the _internal folder).
        The editor opens at once in its own window; closing that window closes the app. The AI part
        (cutting out, removing objects, online search) loads in the background meanwhile, in a
        few seconds; a blue bar shows until it is ready. You can already open pictures and videos.
        Nothing has to be installed: no Python, no Node.js. Microsoft Edge (part of Windows) is
        used for the window; Google Chrome works too. Should the window ever vanish by itself (the
        browser crashed, or the PC ran out of memory), it opens again with your work.

Internet: needed for online background search and AI-made backgrounds. Cutting out people,
        keeping whole pictures, photos from videos and removing objects work offline.

Your settings and work are kept in %LOCALAPPDATA%\BackgroundStudio:
        .env       optional free keys for more daily AI images (Cloudflare, Hugging Face).
                   Open it with Notepad; the steps are written inside. No restart needed.
        logs\      backend.log - send it with any problem report.
        window\    the window's saved work (Continue your last project).

Moving to another PC: copy this whole folder. Settings and saved work stay on each PC.
Removing: delete this folder and %LOCALAPPDATA%\BackgroundStudio.

Windows SmartScreen may warn the first time because the program is not signed:
click "More info" and "Run anyway".
