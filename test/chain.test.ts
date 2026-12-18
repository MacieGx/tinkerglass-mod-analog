// The cleaner and the decoder as view.c chains them (channel filter and phase, offset, noise steps, the decoder in pieces):
// the goggles' NEON build gives the plain C build's phase bytes and fields, on synthetic NTSC and PAL, clean, with clicks,
// strong and weak, in frames of odd sizes, with each click filter and without the channel filter.
// Run: pnpm test (or tsx --test mods/analog/test/chain.test.ts)
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, rmSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { linuxC } from "../../../host/testing.ts";
import { fileURLToPath } from "node:url";
import { tmpDir } from "../../../host/leftovers.ts";

const { after, before, test } = linuxC;

const DIR = resolve(dirname(fileURLToPath(import.meta.url)));
const BIN = tmpDir("tg-chain-");
const IN = join(BIN, "in");
const SRC = [join(DIR, "chain_test.c"), ...["iqlp.c", "offset.c", "fm_cvbs_demod.c"].map((f) => join(DIR, "../view", f))];
// No fused multiply-adds: the decoder's float code then rounds alike on both machines
const FLAGS = ["-Wall", "-Wextra", "-std=gnu11", "-DCVBS_OUT_YUV", "-ffp-contract=off"];
const STREAMS = ["ntsc", "pal"].flatMap((s) => ["phase", "clicks", "strong", "weak"].map((k) => `${s}_${k}`));
const RUNS: [string, string[]][] = STREAMS.flatMap((s): [string, string[]][] => [
  [s, []],
  [s, ["-z"]],
  ...(s.endsWith("clicks") ? [[s, ["-k", "1", "-z"]], [s, ["-k", "0"]]] as [string, string[]][] : []),
  ...(s.endsWith("strong") || s.endsWith("weak") ? [[s, ["-L", "0", "-z"]]] as [string, string[]][] : []),
]);

function run(bin: string[], stream: string, opts: string[]): string {
  const r = spawnSync(bin[0], [...bin.slice(1), "run", join(IN, stream), ...opts], { encoding: "utf8", timeout: 120000 });
  assert.equal(r.status, 0, `${stream} ${opts.join(" ")} failed:\n${r.stdout ?? ""}${r.stderr ?? ""}`);
  return r.stdout.trim();
}

before(() => {
  execFileSync("cc", ["-O2", ...FLAGS, "-o", join(BIN, "chain_test"), ...SRC, "-lm"], { stdio: "inherit" });
  mkdirSync(IN);
  execFileSync(join(BIN, "chain_test"), ["gen", IN], { stdio: "inherit" });
});
after(() => rmSync(BIN, { recursive: true, force: true }));

test("the plain chain decodes the synthetic streams: standard, lines, colour where the signal is clean", () => {
  for (const s of STREAMS) {
    const out = run([join(BIN, "chain_test")], s, []);
    const m = /^fields (\d+) lines (\d+) (NTSC|PAL) colour (\d)/.exec(out);
    assert.ok(m, out);
    assert.equal(m[3], s.startsWith("pal") ? "PAL" : "NTSC", `${s}: ${out}`);
    assert.ok(Number(m[2]) > 4000, `${s}: ${out}`);
    if (s.endsWith("phase") || s.endsWith("strong")) assert.equal(m[4], "1", `${s} has no colour: ${out}`);
  }
});

// The goggles build these with NEON: the same bytes there, in qemu-aarch64
const haveA64 = ["aarch64-linux-gnu-gcc", "qemu-aarch64"].every((t) => spawnSync("sh", ["-c", `command -v ${t}`]).status === 0);
test("the NEON chain gives the plain chain's phase bytes and fields", { skip: haveA64 ? false : "needs aarch64-linux-gnu-gcc and qemu-aarch64" }, () => {
  const a64 = join(BIN, "chain_test_a64");
  execFileSync("aarch64-linux-gnu-gcc", ["-O3", ...FLAGS, "-static", "-o", a64, ...SRC, "-lm"], { stdio: "inherit" });
  for (const [s, opts] of RUNS) {
    assert.equal(run(["qemu-aarch64", a64], s, opts), run([join(BIN, "chain_test")], s, opts), `${s} ${opts.join(" ")}`);
  }
});
