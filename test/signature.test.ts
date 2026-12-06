import assert from "node:assert/strict";
import { test } from "node:test";
import { sign, verify } from "../src/signature.ts";

const now = 1_800_000_000_000;
const ts = String(now / 1000);

test("aceita assinatura valida", () => {
  const sig = sign("segredo", ts, '{"a":1}');
  assert.equal(verify("segredo", ts, '{"a":1}', sig, now), true);
});

test("rejeita corpo adulterado", () => {
  const sig = sign("segredo", ts, '{"a":1}');
  assert.equal(verify("segredo", ts, '{"a":2}', sig, now), false);
});

test("rejeita segredo errado", () => {
  const sig = sign("outro", ts, "x");
  assert.equal(verify("segredo", ts, "x", sig, now), false);
});

test("rejeita timestamp fora da janela (replay)", () => {
  const old = String(now / 1000 - 3600);
  const sig = sign("segredo", old, "x");
  assert.equal(verify("segredo", old, "x", sig, now), false);
});

test("rejeita timestamp nao numerico e assinatura de tamanho diferente", () => {
  assert.equal(verify("s", "abc", "x", "sha256=00", now), false);
  assert.equal(verify("s", ts, "x", "curta", now), false);
});
