// public/board-data.js
// ===================================================================
// Ludo board geometry & helpers (shared constants for the client).
// 15x15 grid. Canvas base size 600x600 (CELL=36, PADDING=30 => 15*36 + 2*30 = 600).
// The 52-cell main track, 4 home stretches, 4 bases, safe cells, and the
// per-color traversal paths are all defined here.
// ===================================================================
(function (global) {
  "use strict";

  const GRID = 15;
  const CELL = 36;
  const PADDING = 30;
  const SIZE = GRID * CELL + 2 * PADDING; // 600

  // -----------------------------------------------------------------
  // Color definitions
  // -----------------------------------------------------------------
  const COLORS = ["red", "blue", "green", "yellow"];

  const COLOR_THEME = {
    red:    { main: "#e74c3c", dark: "#b03a2e", light: "#ff6b6b", glow: "rgba(231,76,60,0.65)" },
    blue:   { main: "#3498db", dark: "#21618c", light: "#5dade2", glow: "rgba(52,152,219,0.65)" },
    green:  { main: "#2ecc71", dark: "#1e8449", light: "#58d68d", glow: "rgba(46,204,113,0.65)" },
    yellow: { main: "#f1c40f", dark: "#b7950b", light: "#f7dc6f", glow: "rgba(241,196,15,0.65)" },
  };

  // -----------------------------------------------------------------
  // MAIN TRACK (52 cells) as [row, col], clockwise starting at index 0.
  // Index 0  = RED start
  // Index 13 = BLUE start
  // Index 26 = GREEN start
  // Index 39 = YELLOW start
  // -----------------------------------------------------------------
  const MAIN_TRACK = [
    [0, 6], [1, 6], [2, 6], [3, 6], [4, 6], [5, 6],          // 0-5   col6 down (red lane into top arm)
    [6, 5], [6, 4], [6, 3], [6, 2], [6, 1], [6, 0],          // 6-11  row6 left  (top of left arm)
    [7, 0],                                                  // 12    left-center (blue home entry)
    [8, 0], [8, 1], [8, 2], [8, 3], [8, 4], [8, 5],          // 13-18 row8 right (bottom of left arm)
    [9, 6], [10, 6], [11, 6], [12, 6], [13, 6], [14, 6],     // 19-24 col6 down (left of bottom arm)
    [14, 7],                                                 // 25    bottom-center (green home entry)
    [14, 8], [13, 8], [12, 8], [11, 8], [10, 8], [9, 8],     // 26-31 col8 up   (right of bottom arm)
    [8, 9], [8, 10], [8, 11], [8, 12], [8, 13], [8, 14],     // 32-37 row8 right (bottom of right arm)
    [7, 14],                                                 // 38    right-center (yellow home entry)
    [6, 14], [6, 13], [6, 12], [6, 11], [6, 10], [6, 9],     // 39-44 row6 left  (top of right arm)
    [5, 8], [4, 8], [3, 8], [2, 8], [1, 8], [0, 8],          // 45-50 col8 up    (right of top arm)
    [0, 7],                                                  // 51    top-center (red home entry)
  ];

  // -----------------------------------------------------------------
  // SAFE CELLS (global indices). 8 total. Cannot be captured here.
  // -----------------------------------------------------------------
  const SAFE_CELLS = [0, 8, 13, 21, 26, 34, 39, 47];

  // -----------------------------------------------------------------
  // Per-color configuration
  // -----------------------------------------------------------------
  const START_INDEX = { red: 0, blue: 13, green: 26, yellow: 39 };

  // Home stretches: 6 cells per color, from the home-entry cell toward center [7,7].
  // positions 52..57 in a token's path map onto these (index 0 here == position 52).
  const HOME_STRETCH = {
    red:    [[1, 7], [2, 7], [3, 7], [4, 7], [5, 7], [6, 7]], // down col 7
    blue:   [[7, 1], [7, 2], [7, 3], [7, 4], [7, 5], [7, 6]], // right row 7
    green:  [[13, 7], [12, 7], [11, 7], [10, 7], [9, 7], [8, 7]], // up col 7
    yellow: [[7, 13], [7, 12], [7, 11], [7, 10], [7, 9], [7, 8]], // left row 7
  };

  // The home-entry cell (last main-track cell) per color, for drawing the colored arrow.
  const HOME_ENTRY_INDEX = { red: 51, blue: 12, green: 25, yellow: 38 };

  // -----------------------------------------------------------------
  // BASE token slots: 4 per color (where tokens sit at position -1).
  // [row, col] in grid units (fractional allowed).
  // -----------------------------------------------------------------
  const BASE_SLOTS = {
    red:    [[1.5, 10.5], [1.5, 12.5], [3.5, 10.5], [3.5, 12.5]], // top-right base
    blue:   [[1.5, 1.5], [1.5, 3.5], [3.5, 1.5], [3.5, 3.5]],     // top-left base
    green:  [[10.5, 1.5], [10.5, 3.5], [12.5, 1.5], [12.5, 3.5]], // bottom-left base
    yellow: [[10.5, 10.5], [10.5, 12.5], [12.5, 10.5], [12.5, 12.5]], // bottom-right base
  };

  // Base square bounds [row0, col0, row1, col1] (inclusive) for drawing.
  const BASE_BOUNDS = {
    red:    [0, 9, 5, 14],
    blue:   [0, 0, 5, 5],
    green:  [9, 0, 14, 5],
    yellow: [9, 9, 14, 14],
  };

  // Finished-token slots: small offsets around center [7,7] per color (4 per color).
  const FINISH_SLOTS = (function () {
    const slots = {};
    const offsets = {
      red:    [[6.4, 6.6], [6.4, 7.4], [6.7, 6.9], [6.7, 7.1]],
      blue:   [[6.6, 6.4], [7.4, 6.4], [6.9, 6.7], [7.1, 6.7]],
      green:  [[7.6, 6.6], [7.6, 7.4], [7.3, 6.9], [7.3, 7.1]],
      yellow: [[6.6, 7.6], [7.4, 7.6], [6.9, 7.3], [7.1, 7.3]],
    };
    Object.keys(offsets).forEach(function (c) { slots[c] = offsets[c]; });
    return slots;
  })();

  const CENTER = [7, 7];

  // -----------------------------------------------------------------
  // Coordinate helpers
  // -----------------------------------------------------------------
  function gridToPixel(row, col) {
    return {
      x: PADDING + col * CELL + CELL / 2,
      y: PADDING + row * CELL + CELL / 2,
    };
  }

  // Convert a token's logical position into a global main-track cell index.
  // Returns -1 if the token is in base, or -2 if in home/finished (no global cell).
  function positionToGlobalCell(color, position) {
    if (position < 0) return -1;
    if (position <= 51) return (START_INDEX[color] + position) % 52;
    return -2; // home stretch or finished
  }

  // Returns the [row, col] grid coordinate for a token's logical position.
  function positionToGrid(color, position) {
    if (position < 0) return null; // caller should use BASE_SLOTS
    if (position <= 51) return MAIN_TRACK[(START_INDEX[color] + position) % 52];
    if (position <= 57) return HOME_STRETCH[color][position - 52];
    return CENTER; // 58 => finished center
  }

  // Returns pixel {x, y} for a token (accounting for base/track/home/finish + stack offset).
  function getTokenPixel(color, position, tokenIndex, stackOffset) {
    tokenIndex = tokenIndex || 0;
    stackOffset = stackOffset || 0;
    let rc;
    if (position < 0) {
      rc = BASE_SLOTS[color][tokenIndex];
    } else if (position >= 58) {
      rc = FINISH_SLOTS[color][tokenIndex];
    } else {
      rc = positionToGrid(color, position);
    }
    const p = gridToPixel(rc[0], rc[1]);
    // small offset so multiple tokens on the same cell don't fully overlap
    p.x += stackOffset * 6;
    p.y += stackOffset * 6;
    return p;
  }

  // Is a global main-track cell index safe?
  function isSafeGlobal(globalIndex) {
    return SAFE_CELLS.indexOf(globalIndex) !== -1;
  }

  // Build the full 57-step path for a color (positions 0..56 mapped to grid coords).
  // (Used for debugging / path preview rendering.)
  function buildPath(color) {
    const path = [];
    for (let p = 0; p <= 57; p++) path.push(positionToGrid(color, p));
    return path;
  }

  const LudoBoard = {
    GRID: GRID,
    CELL: CELL,
    PADDING: PADDING,
    SIZE: SIZE,
    COLORS: COLORS,
    COLOR_THEME: COLOR_THEME,
    MAIN_TRACK: MAIN_TRACK,
    SAFE_CELLS: SAFE_CELLS,
    START_INDEX: START_INDEX,
    HOME_STRETCH: HOME_STRETCH,
    HOME_ENTRY_INDEX: HOME_ENTRY_INDEX,
    BASE_SLOTS: BASE_SLOTS,
    BASE_BOUNDS: BASE_BOUNDS,
    FINISH_SLOTS: FINISH_SLOTS,
    CENTER: CENTER,
    gridToPixel: gridToPixel,
    positionToGlobalCell: positionToGlobalCell,
    positionToGrid: positionToGrid,
    getTokenPixel: getTokenPixel,
    isSafeGlobal: isSafeGlobal,
    buildPath: buildPath,
  };

  global.LudoBoard = LudoBoard;
  if (typeof module !== "undefined" && module.exports) module.exports = LudoBoard;
})(typeof window !== "undefined" ? window : this);
