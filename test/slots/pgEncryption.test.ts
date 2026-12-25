import test from "node:test";
import assert from "node:assert/strict";
import {
  PgWireRandom,
  decodeSlotWire,
  encodeSlotWire,
  wirePosRaw,
} from "../../slots/src/core/pgEncryption";

const fromHex = (hex: string) =>
  new Uint8Array(hex.match(/../g)!.map((byte) => Number.parseInt(byte, 16)));
const toHex = (bytes: Uint8Array) =>
  Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
const identity = (length: number) => Uint8Array.from({ length }, (_, index) => index & 0xff);

test("PgWireRandom reproduces the page L9K sequence for seed 100", () => {
  const random = new PgWireRandom(100);
  const got = Array.from({ length: 8 }, () => random.next());
  assert.deepEqual(got, [
    838867302n,
    847255849n,
    7036875265425553n,
    14144118431976054n,
    59030045613755638108980n,
    59620339735298830504240n,
    495176016304911017059612774967n,
    995303791881522302535487621790n,
  ]);

  const second = new PgWireRandom(100);
  assert.deepEqual(
    Array.from({ length: 8 }, () => second.nextInt(80)),
    [22, 9, 33, 54, 20, 0, 7, 30],
  );
});

test("PgWireRandom.next rejects non-positive bounds", () => {
  assert.throws(() => new PgWireRandom(1).nextInt(0), RangeError);
  assert.throws(() => new PgWireRandom(1).nextInt(-5), RangeError);
  assert.throws(() => new PgWireRandom(1).nextInt(2.5), RangeError);
});

test("wirePosRaw is the digit sum of the game-info index", () => {
  assert.equal(wirePosRaw(0), 0);
  assert.equal(wirePosRaw(9), 9);
  assert.equal(wirePosRaw(1008), 9);
  assert.equal(wirePosRaw(12345), 15);
  assert.equal(wirePosRaw(999999), 54);
  assert.throws(() => wirePosRaw(-1), RangeError);
  assert.throws(() => wirePosRaw(1.5), RangeError);
});

test("encodeSlotWire matches the wire bytes captured from the live game", () => {
  const vectors = [
    {
      marker: 100,
      plain:
        "0a206361366337393764333135653530656562356332663965616663343437316165100118022a133230383536333434" +
        "34353035303038383138316203305f43a9017b14ae47e17a943fb00101c00100",
      wire:
        "0131353f613418c0636464650033353239382a0235656261616534361038303435e101b001623037375f3563ae373847" +
        "3930147b316531a96303303033343466943138300a3666634301653532137a0120",
    },
    {
      marker: 13,
      plain:
        "0a206361366337393764333135653530656562356332663965616663343437316165100118022a133230383536333539" +
        "39353532313633333332396203305f43a9017b14ae47e17a943fb00101c00100",
      wire:
        "3335e13635374701310d39310166653f33133463327b33310039615f0163657a4335032a39b00a343835376463206136" +
        "3930396101353065623214026233363210650132a9c0353518659430336663ae37",
    },
    {
      marker: 219,
      plain:
        "0a206361366337393764333135653530656562356332663965616663343437316165100118022a133230383536333738" +
        "39373638323232323934386203305f43a9017b14ae47e17a943fb00101c00100",
      wire:
        "383814321862613931db3264393762a9b03461c03f363139393237e1003637300133321063436638612a630238321365" +
        "7b32660130945f35350133340a357a6535656501013447ae366330203763650337",
    },
  ];
  for (const vector of vectors) {
    const plain = fromHex(vector.plain);
    const wire = fromHex(vector.wire);
    assert.equal(toHex(encodeSlotWire(plain, vector.marker, 9)), toHex(wire));

    const back = decodeSlotWire(wire, 9);
    assert.equal(back.marker, vector.marker);
    assert.equal(toHex(back.plain), toHex(plain));
  }
});

test("encodeSlotWire matches the in-page permutation for identity input", () => {
  const cases = [
    {
      length: 38,
      marker: 219,
      wire: "1e030b010f06051921db180e041c171f1a2000072410122511151b080d23141d130a1622090c02",
    },
    {
      length: 80,
      marker: 100,
      wire:
        "4c3a3149192f244d1b6409184f2d0e15072a26250c11120320212e04223634302b46414a4b3b0f1e083e130244063745" +
        "173243420b0d1f40053c293d0a1c1d1648383935002c1a143f4e10332827472301",
    },
    {
      length: 413,
      marker: 13,
      wire:
        "ff595f732f71ed5f920d50be09273c974618104945876d231d7fd31865d5373e3801d74a05cb6767a2465b9e765a0f6b" +
        "981b426909432b573775ef3d7ae56b268396de25daf97f331d199aba88749977d63ab229753600c7bc3d01ca9225a51b" +
        "50c8f894344d3f781a7afac0d441f06469e7e10b9361028e5115cf8464652bbbe3b9a7eb804cc18c1149300da66f4b11" +
        "8807120a66fd0b5756870edb05b0282d35541953fb7b9858e862ea7691b35e39d1749f3c411f8bcc0066c5452822ecc3" +
        "f714632f912e5a701c72f30e1e14179cf21621e65906898d03422af62a54aa8a8c4385367e134082ad95bf700779d29a" +
        "24f5314d90850a2cdc3130476f0c47ce788183fe4e33ab4f7bbd6204f4600fe0ee355b737cb6327e9323124f48dfe482" +
        "16443f9934137d3b1f0c085c449b4e84774020207c6803109d797da0899baf5c6dcd5d6a6c8fa13e2253a94cd98a2795" +
        "f15148972d4b8e26d04ab85238a8c48f2e0d63718dddc2805517e92c15c968d8551c049c088b396c866eb53296615de2" +
        "a402602958c606ac905224b481569472ae6efc1ab13b3ab7a3865e1e216a",
    },
  ];
  for (const item of cases) {
    assert.equal(
      toHex(encodeSlotWire(identity(item.length), item.marker, 9)),
      toHex(fromHex(item.wire)),
    );
  }
});

test("decodeSlotWire recovers the captured GameInfo response and re-encodes it", () => {
  const wire = fromHex(
    "9908360024a5063a02cc083808344038e89914a569013b3f3999400100317a00a540380008230905473b2e293f000000" +
      "08d2351443d934b1013b363b0039990a0299080a5f070308003b0039c29999e036990823001206200659a2b0e1370237" +
      "05993bb2b89999011eda0800090001eb85410001310001ae4a363f05068d3b0a9932b83b04032206000099b80033ffe1" +
      "89143f3181000004399a850906013434434d4dba00040099352a00432305ff999a00003839f0100418ec7bc93f390700" +
      "03ff32050709303830384002093499070306343904d9363799014d090a00001e09b8033b9a0000a930aa38004e031e02" +
      "51809902d902a100003939f0310943516819003f01352800181100b836380830bf91c80001003b230d009a0999003bec" +
      "0604990006364b00380a0804180201002730000021010a00ae0502230902990023b80000941300307b3b000330493604" +
      "403b23072900aa94000d1e03350144328582510061d9000954033b30003108053537000023010547323f3607fa140000" +
      "1010190098ff013b2313880023ec030771048500311807ff47006600390839000013000000002908ff36990479013303" +
      "35994b006200993b00003b1901405103aa007a010903ffa53b990056ff00079900000506ff3336001240365a400b0039" +
      "329a013b32424023091862",
  );
  const { plain, marker } = decodeSlotWire(wire, 9);
  assert.equal(marker, 204);
  assert.equal(toHex(plain.subarray(0, 6)), "0a1332303835");
  assert.equal(toHex(encodeSlotWire(plain, marker, 9)), toHex(wire));
});

test("decodeSlotWire is the exact inverse of encodeSlotWire across lengths and pos seeds", () => {
  for (const length of [1, 2, 3, 17, 38, 80, 81, 255, 256, 348, 413]) {
    for (const marker of [0, 1, 127, 255]) {
      for (const posRaw of [0, 9, 89, 1008]) {
        const plain = Uint8Array.from({ length }, (_, index) => (index * 37 + marker) & 0xff);
        const wire = encodeSlotWire(plain, marker, posRaw);
        assert.equal(wire.length, length + 1);
        const back = decodeSlotWire(wire, posRaw);
        assert.equal(back.marker, marker);
        assert.deepEqual(Array.from(back.plain), Array.from(plain));
      }
    }
  }
});

test("encodeSlotWire and decodeSlotWire reject impossible input", () => {
  assert.throws(() => encodeSlotWire(new Uint8Array(0), 0, 0), RangeError);
  assert.throws(() => encodeSlotWire(new Uint8Array(4), 256, 0), RangeError);
  assert.throws(() => encodeSlotWire(new Uint8Array(4), -1, 0), RangeError);
  assert.throws(() => encodeSlotWire(new Uint8Array(4), 1.5, 0), RangeError);
  assert.throws(() => encodeSlotWire(new Uint8Array(4), 1, -1), RangeError);
  assert.throws(() => decodeSlotWire(new Uint8Array(1), 0), RangeError);
  assert.throws(() => decodeSlotWire(new Uint8Array(0), 0), RangeError);
  assert.throws(() => decodeSlotWire(new Uint8Array(4), -1), RangeError);
});
