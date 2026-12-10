import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import nextConfig from "../../next.config.mjs";

// The image is only Next's standalone output, so what the config traces into it decides whether the server starts.
const excluded = nextConfig.outputFileTracingExcludes?.["*"] ?? [];

describe("the standalone server bundle", () => {
  it("is built as a self-contained server", () => {
    expect(nextConfig.output).toBe("standalone");
  });

  it("keeps the native SQLite module external, so its binary is traced in", () => {
    expect(nextConfig.serverExternalPackages).toContain("better-sqlite3");
  });

  it("leaves out sharp and the TypeScript compiler, which the server never loads", () => {
    expect(excluded).toEqual([
      "node_modules/@img/**",
      "node_modules/sharp/**",
      "node_modules/typescript/**",
    ]);
  });

  it("serves images unoptimised, since the optimiser's sharp is left out", () => {
    expect(nextConfig.images?.unoptimized).toBe(true);
  });

  it("never leaves out a package the running server needs", () => {
    for (const needed of [
      "better-sqlite3",
      "bindings",
      "file-uri-to-path",
      "next",
      "react",
      "react-dom",
      "resend",
    ]) {
      const hit = excluded.find(
        (pattern) =>
          pattern === `node_modules/${needed}/**` ||
          pattern.startsWith(`node_modules/${needed}/`),
      );
      expect(hit, `${needed} must stay in the bundle`).toBeUndefined();
    }
    expect(excluded.some((pattern) => pattern.includes("*/**/*"))).toBe(false);
    expect(excluded).not.toContain("node_modules/**");
  });
});

// Fly's builder is one per organisation, and a cache mount with no id is keyed by its path alone.
describe("Next's compiler cache in the image build", () => {
  const dockerfile = readFileSync(join(process.cwd(), "Dockerfile"), "utf8");

  it("is a mount of this app's own, held by one build at a time", () => {
    expect(dockerfile).toContain(
      "RUN --mount=type=cache,id=innospace-bookings-next,target=/app/.next/cache,sharing=locked npm run build",
    );
    expect(dockerfile.match(/target=\/app\/\.next\/cache/g)).toHaveLength(1);
  });
});

// The checks lint every commit; a page's props are held to Next's signature by the build's type pass alone.
describe("the build's own lint and type pass", () => {
  const dockerfile = readFileSync(join(process.cwd(), "Dockerfile"), "utf8");
  const config = async (flag?: string) => {
    vi.resetModules();
    if (flag !== undefined) vi.stubEnv("SKIP_BUILD_CHECKS", flag);
    return (await import("../../next.config.mjs")).default;
  };

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.resetModules();
  });

  it("runs in a build nobody asked to skip it in, so one by hand is still checked", async () => {
    for (const flag of [undefined, "", "0", "true", "yes"]) {
      const built = await config(flag);
      expect(built.typescript, String(flag)).toEqual({
        ignoreBuildErrors: false,
      });
      expect(built.eslint, String(flag)).toEqual({ ignoreDuringBuilds: false });
    }
    expect(nextConfig.typescript?.ignoreBuildErrors).toBe(false);
  });

  it("skips lint alone on a plain 1, which the pipeline's build passes", async () => {
    const built = await config("1");
    expect(built.eslint).toEqual({ ignoreDuringBuilds: true });
    expect(built.typescript).toEqual({ ignoreBuildErrors: false });
  });

  it("reaches the build as an argument that is off unless given", () => {
    const arg = dockerfile.indexOf("\nARG SKIP_BUILD_CHECKS=0\n");
    expect(arg).toBeGreaterThan(dockerfile.indexOf("AS builder"));
    expect(arg).toBeLessThan(dockerfile.indexOf("npm run build"));
    expect(dockerfile).not.toMatch(/SKIP_BUILD_CHECKS=1/);
  });
});

// A layer after a changed one is built, pushed and pulled again whatever it holds.
describe("the layers a release moves", () => {
  const dockerfile = readFileSync(join(process.cwd(), "Dockerfile"), "utf8");
  const runner = dockerfile.slice(dockerfile.indexOf("AS runner"));

  it("takes the traced modules out of the bundle, in the step that builds it", () => {
    expect(dockerfile).toMatch(
      /npm run build \\\n {4}#[^\n]+\n {4}&& mv \.next\/standalone\/node_modules \/app\/runtime-modules\n/,
    );
  });

  it("copies what a commit seldom changes first, the modules before the app's own code", () => {
    const copied = [...runner.matchAll(/^COPY (?:--\S+ )*(\S+) (\S+)$/gm)].map(
      (m) => `${m[1]} ${m[2]}`,
    );
    expect(copied).toEqual([
      "docker-entrypoint.sh /app/docker-entrypoint.sh",
      "/app/public ./public",
      "/app/runtime-modules ./node_modules",
      "/app/.next/standalone ./",
      "/app/.next/static ./.next/static",
    ]);
  });

  it("builds nothing between those copies, which would be built again with the app", () => {
    const from = runner.indexOf("COPY ");
    expect(runner.slice(from)).not.toMatch(/^RUN /m);
  });
});
