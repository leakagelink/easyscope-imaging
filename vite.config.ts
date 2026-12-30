// @lovable.dev/vite-tanstack-config already includes the following — do NOT add them manually
// or the app will break with duplicate plugins:
//   - TanStack devtools (dev-only, first), tanstackStart, viteReact, tailwindcss, tsConfigPaths,
//     nitro (build-only using cloudflare as a default target), VITE_* env injection, @ path alias,
//     React/TanStack dedupe, error logger plugins, and sandbox detection (port/host/strictPort).
// You can pass additional config via defineConfig({ vite: { ... }, etc... }) if needed.
import { defineConfig } from "@lovable.dev/vite-tanstack-config";

// Native builds need a static client shell. The default `vite build` stays SSR for the web app.
const nativeBuild =
  process.env.CAPACITOR === "1" ||
  (process.argv.includes("--mode") && process.argv[process.argv.indexOf("--mode") + 1] === "capacitor");

export default defineConfig({
  tanstackStart: {
    // Redirect TanStack Start's bundled server entry to src/server.ts (our SSR error wrapper).
    // nitro/vite builds from this
    server: { entry: "server" },
    ...(nativeBuild
      ? {
          spa: {
            enabled: true,
            prerender: {
              // Written as dist/client/index.html for Capacitor's webDir.
              outputPath: "/index",
            },
          },
        }
      : {}),
  },
  ...(nativeBuild ? { nitro: false as const } : {}),
});
