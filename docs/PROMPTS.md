# SafeHer UI v2: the 12 checkpoint prompts (print only the next one; markers are for sed)

<!-- CP1 -->
SafeHer UI v2 | CP1/12: Foundation: re-skin the whole app
Attach: SafeHer_UI_CP0.zip. Unzip it in /home/claude and read ONLY docs/UI_V2.md (the master brief; if it is missing, say so and stop). STATE "next" should be CP1; if STATE disagrees, follow STATE and say so in one line.
GOAL: One move, whole app: new tokens (dark + pearl-light), aurora sky with grain, glass surfaces, press/focus feel. No layout redesign yet.
DO:
1. cat docs/recipes/01-tokens.css docs/recipes/02-aurora.css docs/recipes/03-surfaces-motion.css > luxe.css. In index.html add <link rel="stylesheet" href="luxe.css" /> right after the polish.css link and set theme-color to #07060F. In sw.js add 'luxe.css' to SHELL and set V to 'safeher-v23'.
2. Append to luxe.css: :root:root .sos-hero::before,:root:root .sos-pulse-ring::after{animation:none} (kills two old Home loops until CP3).
3. Run: python3 docs/ui_check.py home contacts tools safety translator. View each image once. Fix only real clashes (a dark box in light theme, unreadable text, leftover blobs/blur) with :root:root overrides. Do not redesign layouts.
4. Run python3 docs/ui_check.py --sos once.
DONE WHEN: both themes read as one family on all 5 tabs; hscroll False at 360; errors [] and contrast []; infinite <=2 on Home, 1 elsewhere; --sos ok.
Then run the Quality Gate and BANK as the brief says (STATE, SafeHer_UI_CP1.zip, present_files, then print prompt CP2 from docs/PROMPTS.md). If budget runs low, BANK what works and set STATE next to "CP1 (what is left)". Decide everything, ask nothing.
<!-- /CP1 -->

<!-- CP2 -->
SafeHer UI v2 | CP2/12: Chrome: header, glass dock, SOS pill, toast
Attach: SafeHer_UI_CP1.zip. Unzip it in /home/claude and read ONLY docs/UI_V2.md (the master brief; if it is missing, say so and stop). STATE "next" should be CP2; if STATE disagrees, follow STATE and say so in one line.
GOAL: The frame she touches every second: a floating glass dock whose lens slides under the active tab, a coral SOS pill on every non-Home tab, a toast that never covers anything important.
DO:
1. cat docs/recipes/05-dock-pill-toast.css >> luxe.css and cp docs/recipes/luxe.js luxe.js. In index.html add <script src="luxe.js" defer></script> after the last script tag. In sw.js add 'luxe.js' to SHELL and bump V to safeher-v24.
2. Check the lens on all 5 tabs, labels unclipped at 360 (--w 360), the pill visible only on non-Home tabs and hidden while #sos-countdown / #sos-active / #fake-call-overlay is open, the toast never over the chips, the pill or the dock.
3. Style #undo-bar like the toast (glass, one action >=48px), above the dock, not colliding with the pill.
4. Run python3 docs/ui_check.py --sos: the second line must say via 'pill'.
DONE WHEN: --sos ok through the pill (second line says via 'pill'); no small item left in header, dock and chips; rubric >=16 on Contacts (dark + light).
Then run the Quality Gate and BANK as the brief says (STATE, SafeHer_UI_CP2.zip, present_files, then print prompt CP3 from docs/PROMPTS.md). If budget runs low, BANK what works and set STATE next to "CP2 (what is left)". Decide everything, ask nothing.
<!-- /CP2 -->

<!-- CP3 -->
SafeHer UI v2 | CP3/12: Lantern orb + Shield ring + Home composition
Attach: SafeHer_UI_CP2.zip. Unzip it in /home/claude and read ONLY docs/UI_V2.md (the master brief; if it is missing, say so and stop). STATE "next" should be CP3; if STATE disagrees, follow STATE and say so in one line.
GOAL: Make Home the storefront: one glowing lantern floating on the aurora, a teal Shield ring that shows real protection, nothing competing.
DO:
1. cat docs/recipes/04-orb-shield.css >> luxe.css; bump sw V.
2. Compose at 390x844, 360x640 and 440x900 (--w/--h): orb >=200px and fully above the dock at 360x640, tagline and hint centred, no card, chips in one row.
3. Tune by eye: highlight softness, rim light, ring thickness, light-theme glow. Test the ring at 0..4 with a throwaway Playwright snippet that seeds contacts/telegram/geolocation (never change the app for this).
4. Ignition: tagline > orb > hint in <=600 ms, tappable at t=0. Press: the orb sinks (in the recipe; verify). --sos unchanged.
DONE WHEN: rubric >=16 on Home dark + light at both sizes; infinite == 3 on Home; Shield ring renders 0..4; --sos ok.
Then run the Quality Gate and BANK as the brief says (STATE, SafeHer_UI_CP3.zip, present_files, then print prompt CP4 from docs/PROMPTS.md). If budget runs low, BANK what works and set STATE next to "CP3 (what is left)". Decide everything, ask nothing.
<!-- /CP3 -->

<!-- CP4 -->
SafeHer UI v2 | CP4/12: SOS journey (Crisis Mode): countdown, SOS active, fake call
Attach: SafeHer_UI_CP3.zip. Unzip it in /home/claude and read ONLY docs/UI_V2.md (the master brief; if it is missing, say so and stop). STATE "next" should be CP4; if STATE disagrees, follow STATE and say so in one line.
GOAL: Orb > countdown > active should feel like one family, but stripped: huge, high-contrast, instant, free of decoration.
DO:
1. Countdown: giant tabular numeral inside an @property angle ring that drains smoothly over the 3 s; one huge Cancel (>=72px tall); nothing else on screen.
2. SOS active: vertical stepper of the existing status lines with stroke-drawn checks; fix Call 112 contrast (measured 3.2:1: use #D62A4A with white, or ink on coral); one primary action per screen.
3. Fake call: believable dark call screen, call buttons >=72px.
4. While any of the three overlays is open, pause aurora, halo and rim with body:has(...) so total infinite <=3 (measured with Home behind: 4 / 4 / 6).
5. Both themes (watch for a dark page behind a light popup).
DONE WHEN: ui_check "#sos-countdown" "#sos-active" "#fake-call-overlay": infinite <=3, contrast [], small []; --sos ok.
Then run the Quality Gate and BANK as the brief says (STATE, SafeHer_UI_CP4.zip, present_files, then print prompt CP5 from docs/PROMPTS.md). If budget runs low, BANK what works and set STATE next to "CP4 (what is left)". Decide everything, ask nothing.
<!-- /CP4 -->

<!-- CP5 -->
SafeHer UI v2 | CP5/12: Home rest: quick actions and location cards
Attach: SafeHer_UI_CP4.zip. Unzip it in /home/claude and read ONLY docs/UI_V2.md (the master brief; if it is missing, say so and stop). STATE "next" should be CP5; if STATE disagrees, follow STATE and say so in one line.
GOAL: Below the orb nothing competes with it: calm hierarchy, scale contrast, no uniform card stack.
DO:
1. Break the 3 equal .qa tiles: one tall primary tile (Fake call, ~58% width) beside two stacked compact tiles (CSS grid only), >=56px tall, icon in a soft glowing well (lilac = interactive, teal = location).
2. "Your Location" card: one quiet glass row (icon, address, >=48px refresh).
3. #share-card (shown after a location fix; to preview, remove .hidden in a throwaway snippet): glass card, the Fast2SMS key row as a quiet inset, WhatsApp green (--whatsapp) only on its button, every target >=48px.
4. First-run Home (no contacts): ring at 0, the chip says what is missing (existing text), nothing else shouts.
DONE WHEN: rubric >=16 on Home (390x844 and 360x640, dark + light); small []; infinite 3.
Then run the Quality Gate and BANK as the brief says (STATE, SafeHer_UI_CP5.zip, present_files, then print prompt CP6 from docs/PROMPTS.md). If budget runs low, BANK what works and set STATE next to "CP5 (what is left)". Decide everything, ask nothing.
<!-- /CP5 -->

<!-- CP6 -->
SafeHer UI v2 | CP6/12: Onboarding + Settings sheet
Attach: SafeHer_UI_CP5.zip. Unzip it in /home/claude and read ONLY docs/UI_V2.md (the master brief; if it is missing, say so and stop). STATE "next" should be CP6; if STATE disagrees, follow STATE and say so in one line.
GOAL: The first 60 seconds and the control room feel like luxury.
DO:
1. Onboarding (.ob-*; python3 docs/ui_check.py onboarding): aurora behind, big display headline, segmented progress that fills on a spring, step change slide + fade <=320 ms, language toggle >=48px (measured 44), Next >=56px at the bottom, Skip quiet but visible.
2. Settings (.sheet, .sheet-backdrop, .sheet-row; ui_check settings): spring up from the bottom, grabber handle, opaque glass (nothing showing through), rows >=56px with icons in wells, spring toggles (thumb stretches on press), close by backdrop tap and a visible control.
3. Both themes, also at --w 360.
DONE WHEN: onboarding + settings: small [], contrast [], rubric >=16 in both themes.
Then run the Quality Gate and BANK as the brief says (STATE, SafeHer_UI_CP6.zip, present_files, then print prompt CP7 from docs/PROMPTS.md). If budget runs low, BANK what works and set STATE next to "CP6 (what is left)". Decide everything, ask nothing.
<!-- /CP6 -->

<!-- CP7 -->
SafeHer UI v2 | CP7/12: Contacts
Attach: SafeHer_UI_CP6.zip. Unzip it in /home/claude and read ONLY docs/UI_V2.md (the master brief; if it is missing, say so and stop). STATE "next" should be CP7; if STATE disagrees, follow STATE and say so in one line.
GOAL: She sees the people who protect her first; adding someone feels delightful.
DO:
1. Saved list above the Add form by CSS only (#tab-contacts flex column + order); with no contacts the form stays first (:has).
2. Gradient-initial avatars: hue from the name (family lilac/rose/teal) via <=12 lines in luxe.js (keep luxe.js <=100 lines); Primary = teal chip; call/delete >=48px (the Telegram button measured 47px); Telegram status row quiet.
3. New rows spring in; the success moment draws a teal check (stroke-dash, one-shot).
4. The JS-built call-options popup matches the glass sheet language in both themes.
DONE WHEN: with 2 contacts the list is visible above the fold at 390x844; rubric >=16; small [].
Then run the Quality Gate and BANK as the brief says (STATE, SafeHer_UI_CP7.zip, present_files, then print prompt CP8 from docs/PROMPTS.md). If budget runs low, BANK what works and set STATE next to "CP7 (what is left)". Decide everything, ask nothing.
<!-- /CP7 -->

<!-- CP8 -->
SafeHer UI v2 | CP8/12: Tools
Attach: SafeHer_UI_CP7.zip. Unzip it in /home/claude and read ONLY docs/UI_V2.md (the master brief; if it is missing, say so and stop). STATE "next" should be CP8; if STATE disagrees, follow STATE and say so in one line.
GOAL: Timer and fake call: calm, one action per card.
DO:
1. Safety timer: when running show big tabular numerals in an @property ring; select >=48; Start/Cancel >=56.
2. Fake incoming call card: two fields + one primary action, quiet.
3. Any other card on #tab-tools gets the glass system with scale contrast between title and body.
4. Timer-done / call-start moments get one-shot motion <=600 ms.
DONE WHEN: ui_check tools (also --w 360): small [], contrast [], rubric >=16.
Then run the Quality Gate and BANK as the brief says (STATE, SafeHer_UI_CP8.zip, present_files, then print prompt CP9 from docs/PROMPTS.md). If budget runs low, BANK what works and set STATE next to "CP8 (what is left)". Decide everything, ask nothing.
<!-- /CP8 -->

<!-- CP9 -->
SafeHer UI v2 | CP9/12: Track + Translate
Attach: SafeHer_UI_CP8.zip. Unzip it in /home/claude and read ONLY docs/UI_V2.md (the master brief; if it is missing, say so and stop). STATE "next" should be CP9; if STATE disagrees, follow STATE and say so in one line.
GOAL: Tracker, evidence and translator feel like instruments, not forms.
DO:
1. Track: tracker state pill (static dot, one-shot ring on change), Start/Stop >=56; Audio Evidence: .duration-chip >=48 (measured 36), record button in lilac (coral is emergency only), .evidence-item rows with >=48 actions.
2. Translate: .mode-switch-btn as a segmented glass control with a sliding lens (:has, like the dock), >=48 (measured 36); .lang-picker + .lang-swap >=48; one big primary listen button; translation text large and calm.
3. Unclipped at 360 on both tabs.
DONE WHEN: ui_check safety translator (also --w 360): small [], contrast [], rubric >=16.
Then run the Quality Gate and BANK as the brief says (STATE, SafeHer_UI_CP9.zip, present_files, then print prompt CP10 from docs/PROMPTS.md). If budget runs low, BANK what works and set STATE next to "CP9 (what is left)". Decide everything, ask nothing.
<!-- /CP9 -->

<!-- CP10 -->
SafeHer UI v2 | CP10/12: States + delight sweep
Attach: SafeHer_UI_CP9.zip. Unzip it in /home/claude and read ONLY docs/UI_V2.md (the master brief; if it is missing, say so and stop). STATE "next" should be CP10; if STATE disagrees, follow STATE and say so in one line.
GOAL: Empty, error and loading states are as beautiful as the happy path; the endings are designed.
DO:
1. Style .state-msg (data-state empty/error/loading): inline SVG line art (lilac + teal, 64-96px) + the existing line + the existing action; skeleton shimmer only while loading.
2. Stroke-drawn checks and a calm toast for: SOS cancelled, contact added, tracker started, timer done (existing texts only).
3. Haptics audit: feature-detected, obey safeher_vibrate, nothing added on the orb beyond the existing buzz; confirm no sounds exist.
4. Reduced-motion audit via Playwright reduced_motion='reduce': no infinite animation remains.
DONE WHEN: gates green; notes list the 3 state variants you verified and the reduced-motion result.
Then run the Quality Gate and BANK as the brief says (STATE, SafeHer_UI_CP10.zip, present_files, then print prompt CP11 from docs/PROMPTS.md). If budget runs low, BANK what works and set STATE next to "CP10 (what is left)". Decide everything, ask nothing.
<!-- /CP10 -->

<!-- CP11 -->
SafeHer UI v2 | CP11/12: App icon + manifest
Attach: SafeHer_UI_CP10.zip. Unzip it in /home/claude and read ONLY docs/UI_V2.md (the master brief; if it is missing, say so and stop). STATE "next" should be CP11; if STATE disagrees, follow STATE and say so in one line.
GOAL: The icon on her home screen is the lantern.
DO:
1. Design an SVG icon: deep violet field, coral > ember glass orb with a thin teal arc, no text; orb inside the central 60% (maskable safe zone).
2. Render PNGs with Playwright (screenshot an HTML page holding the SVG, omit_background) to icons/icon-180.png, icon-192.png, icon-512.png: same names, same sizes (no SVG libraries installed).
3. manifest.webmanifest theme_color + background_color and index.html theme-color: #07060F. Bump sw V.
4. View one contact sheet of the three sizes.
DONE WHEN: icons crisp at 3 sizes, manifest valid JSON, sw V bumped.
Then run the Quality Gate and BANK as the brief says (STATE, SafeHer_UI_CP11.zip, present_files, then print prompt CP12 from docs/PROMPTS.md). If budget runs low, BANK what works and set STATE next to "CP11 (what is left)". Decide everything, ask nothing.
<!-- /CP11 -->

<!-- CP12 -->
SafeHer UI v2 | CP12/12: Final QA
Attach: SafeHer_UI_CP11.zip. Unzip it in /home/claude and read ONLY docs/UI_V2.md (the master brief; if it is missing, say so and stop). STATE "next" should be CP12; if STATE disagrees, follow STATE and say so in one line.
GOAL: Everything green, nothing regressed.
DO:
1. Matrix, screens batched per call, view at most 3 images: home contacts tools safety translator settings onboarding "#sos-countdown" "#sos-active" "#fake-call-overlay" at (--w 360 --h 640), (--w 390), (--w 440 --h 900).
2. python3 docs/ui_check.py --sos three times. Fix ONLY failures: hscroll, errors, contrast, small <48 (primary <56), infinite >3.
3. luxe.css <=40KB, luxe.js <=100 lines, sw SHELL has luxe.css + luxe.js + icons, V bumped, no console errors.
4. Append "## UI v2" (<=6 lines) to docs/PLAN.md. Final zip name: SafeHer_UI_FINAL.zip.
DONE WHEN: all gates green; rubric >=16 on Home, Contacts, Tools, Track, Translate, Settings.
Then run the Quality Gate and BANK as the brief says (STATE, SafeHer_UI_FINAL.zip, present_files). There is no next prompt: finish with a 5-line summary of what changed and how to deploy (docs/HOSTING.md). If budget runs low, BANK what works. Decide everything, ask nothing.
<!-- /CP12 -->

