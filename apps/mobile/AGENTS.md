This is an Expo/React Native mobile application. Prioritize mobile-first patterns, performance, and cross-platform compatibility.

## Expo has changed — do not trust your training data

Expo ships breaking changes every SDK release. APIs you remember are likely renamed, moved, or removed. Before writing any code that touches an Expo, EAS, or React Native API:

1. Read the major version of the `expo` package in `package.json`.
2. Fetch the matching versioned docs: `https://docs.expo.dev/versions/v<major>.0.0/`
3. For anything else, fetch https://docs.expo.dev/llms.txt — an index of all Expo docs with corrections to common LLM misconceptions. Follow its links to the specific page you need; never answer from memory.

## Commands

The repo uses pnpm workspaces; run these from `apps/mobile`.

```bash
npx expo install <package>  # ALWAYS use instead of pnpm add: resolves SDK-compatible versions
npx expo start              # dev server (--tunnel for the phone, --web for the browser)
pnpm lint                   # eslint
pnpm typecheck              # tsc --noEmit
pnpm test                   # jest
npx expo-doctor             # diagnose dependency and config issues
```

Run lint, typecheck and tests before declaring any task done.

## Navigation

No Expo Router. `App.tsx` mounts a small in-house navigator in `src/nav/`: five tabs, each with its own stack
(`stack.ts`), routes collected from each tab's `src/screens/<tab>/routes.ts` into `routes.ts`, browser history on web
(`webHistory.ts`). Add a screen by adding a route to its tab's `routes.ts`; push it with `useNav()`.

## Building with EAS

Use EAS to build, sign, and submit the app in the cloud (`eas build`, `eas submit`) and to ship over-the-air updates (`eas update`) — no local Xcode or Android Studio required. Run EAS CLI as `npx eas-cli@latest <command>`.
Docs: https://docs.expo.dev/eas/index.md

## Rules

- If `ios/` and `android/` directories do not exist, they are generated (Continuous Native Generation). Never create or edit them by hand — configure native behavior in `app.json` and config plugins.
- Expo Go only includes its bundled native modules. After adding a library with native code, the app needs a development build: `npx expo run:ios|android` locally, or `eas build --profile development`.
- Prefer recommended Expo modules over third-party libraries, and check your available skills before adding dependencies. Docs: https://docs.expo.dev/versions/latest/index.md
