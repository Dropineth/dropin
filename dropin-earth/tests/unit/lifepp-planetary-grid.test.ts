import assert from "node:assert/strict";
import test from "node:test";
import { locateH3Cell, readGridPoint, readH3Cell, readPlanningCell } from "../../apps/web/src/data/planetary-grid";

const point = { latitude: 37.775938728915946, longitude: -122.41795063018799 };

test("published H3 test coordinate resolves across every level with a bounded drill step", () => {
  assert.equal(locateH3Cell(point, 9).id, "8928308280fffff");
  for (let resolution = 0; resolution <= 15; resolution++) {
    const cell = locateH3Cell(point, resolution);
    assert.equal(cell.resolution, resolution);
    assert.ok(cell.areaSquareMetres > 0);
    assert.equal(cell.evidenceStatus, "unknown");
    if (resolution === 0) assert.equal(cell.parent, null);
    else {
      assert.ok(cell.parent);
      const parent = readH3Cell(cell.parent);
      assert.equal(parent.resolution, resolution - 1);
      assert.ok(parent.children.includes(cell.id));
    }
    if (resolution === 15) assert.deepEqual(cell.children, []);
    else assert.ok(cell.children.length === 6 || cell.children.length === 7);
  }
  const pentagon = readH3Cell("8009fffffffffff");
  assert.equal(pentagon.pentagon, true);
  assert.equal(pentagon.children.length, 6);
});

test("invalid spatial inputs do not become queries and antimeridian aliases share an index", () => {
  assert.equal(readGridPoint("91", "0"), null);
  assert.equal(readGridPoint("37", "181"), null);
  assert.equal(readGridPoint("1e1", "0"), null);
  assert.equal(readGridPoint("0.123456789", "0"), null);
  assert.deepEqual(readGridPoint("-.25", "+180"), { latitude: -.25, longitude: 180 });
  assert.throws(() => locateH3Cell(point, 16), RangeError);
  assert.throws(() => locateH3Cell(point, 3.5), RangeError);
  assert.throws(() => locateH3Cell({ latitude: NaN, longitude: 0 }, 3), RangeError);
  assert.throws(() => readH3Cell("8ffffffffffffff"), RangeError);
  for (const resolution of [0, 4, 15]) {
    assert.equal(locateH3Cell({ latitude: 0, longitude: -180 }, resolution).id,
      locateH3Cell({ latitude: 0, longitude: 180 }, resolution).id);
  }
});

test("the separate planning lattice preserves 3 km spacing and reports polar gaps", () => {
  const origin = readPlanningCell({ latitude: 0, longitude: 0 });
  const next = readPlanningCell({ latitude: 0, longitude: .03 });
  assert.ok(origin && next);
  assert.equal(origin.id, "ease6933-hex3km-v1:0:0");
  assert.equal(next.id, "ease6933-hex3km-v1:1:0");
  assert.equal(next.crs, "EPSG:6933");
  assert.equal(next.widthMetres, 3_000);
  assert.equal(next.center.eastMetres - origin.center.eastMetres, 3_000);
  assert.equal(next.evidenceStatus, "unknown");
  assert.deepEqual(readPlanningCell({ latitude: 45, longitude: 180 }), readPlanningCell({ latitude: 45, longitude: -180 }));
  assert.equal(readPlanningCell({ latitude: 86.01, longitude: 0 }), null);
  assert.equal(readPlanningCell({ latitude: -90, longitude: 0 }), null);
  assert.ok(readPlanningCell({ latitude: 86, longitude: 0 }));
});
