// Shared v4 descriptors recovered offline from static/client/slots/shared.
// framework.json contains lookupType(...).parent.nested field descriptors from
// common + the private constructors registered by bvframework (see SKILL.md).
import framework from "./framework.json" with { type: "json" };

// handleCommonProtoNested. A game can explicitly override pf with addInt32.
export const REQUEST_ENVELOPE = [
  { name: "atk", id: 1, type: "string" },
  { name: "btt", id: 2, type: "int32" },
  { name: "pf", id: 3, type: "uint32" },
  { name: "wk", id: 12, type: "string" },
];

// APIClient.getGameInfo conditionally appends eatk. This is not a BetRequest.
export const GAME_INFO_REQUEST = [
  ...REQUEST_ENVELOPE,
  { name: "eatk", id: 4, type: "string" },
  { name: "wid", id: 11, type: "uint32" },
  { name: "ocr", id: 13, type: "string" },
  { name: "cs", id: 21, type: "double" },
  { name: "ml", id: 22, type: "int32" },
].sort((a, b) => a.id - b.id);

// SystemModel.deserializerCommonInfo extracts ci=900. deserializerGameInfo
// then decodes the same bytes with CommonInfo + the game's system model.
export const SYSTEM_ENVELOPE = [
  { name: "bl", id: 1, type: "double" },
  { name: "inwe", id: 2, type: "bool" },
  { name: "iuwe", id: 3, type: "bool" },
  { name: "cc", id: 4, type: "string" },
  { name: "fb", id: 21, type: "FeatureBuy" },
  { name: "gcs", id: 24, type: "GameConfigurationSetting", keyType: "string" },
];

// PlayerModel (7–14) and TransactionModel read the same response bytes.
export const RESPONSE_ENVELOPE = [
  { name: "sid", id: 1, type: "string" },
  { name: "psid", id: 2, type: "string" },
  { name: "st", id: 3, type: "int32" },
  { name: "nst", id: 4, type: "int32" },
  { name: "pf", id: 5, type: "int32" },
  { name: "aw", id: 6, type: "double" },
  { name: "wid", id: 7, type: "uint32" },
  { name: "wt", id: 8, type: "string" },
  { name: "wk", id: 9, type: "string" },
  { name: "wbn", id: 10, type: "Bonus" },
  { name: "wfg", id: 11, type: "FreeGame" },
  { name: "blb", id: 12, type: "double" },
  { name: "blab", id: 13, type: "double" },
  { name: "bl", id: 14, type: "double" },
  { name: "tb", id: 15, type: "double" },
  { name: "tbb", id: 16, type: "double" },
  { name: "tw", id: 17, type: "double" },
  { name: "np", id: 18, type: "double" },
  { name: "ocr", id: 19, type: "string" },
  { name: "mr", id: 20, type: "CommonMarkRead" },
  { name: "ge", id: 21, type: "int32", repeated: true },
  { name: "pmt", id: 72, type: "bytes" },
];

export const FRAMEWORK_TYPES = new Map(Object.entries(framework));
export const NULLABLE_WRAPPERS = new Map();
for (const [name, fields] of FRAMEWORK_TYPES) {
  if (name.endsWith("Nullable")) NULLABLE_WRAPPERS.set(fields.__value.type, name);
}

// A missing BetHistory key is an observation for one game, not a global
// exemption for an identically named Spin field in every other game.
const historyExtras = new Map(Object.entries({
  48: "crtw imw", 54: "imw", 68: "idr orl rc",
  85: "snww wslw", 89: "ptbr", 117: "ft",
  135: "crtw", 1312883: "snww", 1451122: "lw sw wsc",
  1508783: "crtw", 1623475: "crtw icc ich inttmh ptbr",
  1695365: "crtw imw orl sw", 1879752: "itr orl",
}).map(([gid, names]) => [gid, new Set(names.split(" "))]));

export function historyOnly(gid, name) {
  return name === "ab" || historyExtras.get(String(gid))?.has(name) === true;
}

export function transactionType(messages) {
  const candidates = messages.filter(({ type: { fields } }) =>
    fields.sid?.id === 1 && fields.ml?.id === 51 && fields.cs?.id === 52);
  if (candidates.length !== 1) throw Error(`expected a single transaction response, found ${candidates.length}`);
  return candidates[0];
}
