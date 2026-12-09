// Product pictures, drawn in code.
//
// Why not photos: this app runs offline on a phone at a mall with patchy Wi-Fi, and a grid of broken
// image boxes on stage is worse than no grid at all. A hand-drawn SVG is ~400 bytes, never fails to
// load, and can't be mistaken for a real product photo — which matters when the counts are demo data.
//
// Every icon is drawn on a 24×24 grid with currentColor strokes, so it inherits the tile's tint.
// `icon(name)` picks by keyword, so a vendor adding "Kopi O" gets a cup rather than a question mark.
"use strict";

const P = (d, extra) => `<path d="${d}"${extra || ""}/>`;

// The catalogue. Order matters: the first keyword that appears in the product name wins, so put the
// more specific words first ("iced tea" before "tea").
const SHAPES = [
  // Drinks
  ["latte",    P("M5 8h11v6a5 5 0 0 1-5 5H10a5 5 0 0 1-5-5V8z") + P("M16 9h1.5a2.5 2.5 0 0 1 0 5H16") + P("M8 5.5c0-1 1-1.2 1-2.2") + P("M12 5.5c0-1 1-1.2 1-2.2")],
  ["coffee",   P("M5 8h11v6a5 5 0 0 1-5 5H10a5 5 0 0 1-5-5V8z") + P("M16 9h1.5a2.5 2.5 0 0 1 0 5H16")],
  ["cold brew", P("M6 7h9v7a4.5 4.5 0 0 1-4.5 4.5A4.5 4.5 0 0 1 6 14V7z") + P("M9 4.5v2") + P("M12 4v2.5") + P("M15 4.5v2") + P("M8.5 12.5h4")],
  ["tea",      P("M6 9h10v5a5 5 0 0 1-10 0V9z") + P("M16 10.5h1.4a2 2 0 0 1 0 4H16") + P("M11 6.5l2-2")],
  ["water",    P("M12 3.5c3 3.6 5.5 6.4 5.5 9a5.5 5.5 0 0 1-11 0c0-2.6 2.5-5.4 5.5-9z")],
  ["juice",    P("M7 4h10l-1.4 14a2 2 0 0 1-2 1.8h-3.2a2 2 0 0 1-2-1.8L7 4z") + P("M7.6 10h8.8")],
  ["soda",     P("M8 6h8v12a2 2 0 0 1-2 2h-4a2 2 0 0 1-2-2V6z") + P("M8 6V4.5h8V6") + P("M8 11h8")],

  // Fashion
  ["tote",     P("M5 8h14l-1.3 11a2 2 0 0 1-2 1.8H8.3a2 2 0 0 1-2-1.8L5 8z") + P("M9 8V6.5a3 3 0 0 1 6 0V8")],
  ["shirt",    P("M9 3.5 5 5.5 6.5 9 8.5 8.3V20h7V8.3l2 .7L19 5.5l-4-2-1.2 1.6h-2.6L9 3.5z")],
  ["scarf",    P("M6.5 4.5h11v3h-11z") + P("M9 7.5 8 19l2.5.6L12 8") + P("M15 7.5 16 19l-2.5.6")],
  ["jeans",    P("M7 3.5h10l-.6 8.5-.9 8h-3l-.5-7h-.4l-.5 7h-3l-.9-8L7 3.5z") + P("M7.4 8.5h9.2")],
  ["batik",    P("M5 4.5h14v15H5z") + P("M9 8.5c1.5 1 1.5 3 0 4") + P("M14 8.5c-1.5 1-1.5 3 0 4") + P("M8 15.5h8")],

  // Beauty
  ["serum",    P("M10 8h4v10a2 2 0 0 1-2 2h0a2 2 0 0 1-2-2V8z") + P("M10.5 8V5.5h3V8") + P("M11 3.5h2") + P("M10 12h4")],
  ["balm",     P("M8 12h8v6a2 2 0 0 1-2 2h-4a2 2 0 0 1-2-2v-6z") + P("M9.5 12V9h5v3") + P("M10 6.5h4")],
  ["mask",     P("M5.5 8h13v4.5a6.5 6.5 0 0 1-6.5 6.5A6.5 6.5 0 0 1 5.5 12.5V8z") + P("M9 11.5h1.5") + P("M13.5 11.5H15")],
  ["soap",     P("M6.5 9h11v8a2 2 0 0 1-2 2h-7a2 2 0 0 1-2-2V9z") + P("M9 9V6.5a3 3 0 0 1 6 0V9") + P("M12 13.5c1.2 1.2 1.2 2.2 0 3.4-1.2-1.2-1.2-2.2 0-3.4z")],

  // Kids
  ["plush",    P("M12 6.5a3.5 3.5 0 1 1 0 7 3.5 3.5 0 0 1 0-7z") + P("M8 4.5 6 3v3.5") + P("M16 4.5 18 3v3.5") + P("M9 13.5c0 3 1.3 5 3 5s3-2 3-5")],
  ["building", P("M4.5 19V9l4-2v12") + P("M8.5 19V5l6 2.5V19") + P("M14.5 19v-6l4 1.5V19") + P("M3 19h18")],
  ["sticker",  P("M6 5.5h9l4 4v9a1.5 1.5 0 0 1-1.5 1.5h-11A1.5 1.5 0 0 1 5 18.5V7A1.5 1.5 0 0 1 6.5 5.5z") + P("M15 5.5v4h4") + P("M9 13h5") + P("M9 16h3")],
  ["toy",      P("M7 10h10v6a3 3 0 0 1-3 3h-4a3 3 0 0 1-3-3v-6z") + P("M9 10V7a3 3 0 0 1 6 0v3")],

  // Gifts & home
  ["basket",   P("M4.5 9h15l-1.5 9a2 2 0 0 1-2 1.6H8a2 2 0 0 1-2-1.6L4.5 9z") + P("M8.5 9 10 5") + P("M15.5 9 14 5") + P("M7 12.5h10")],
  ["candle",   P("M8 11h8v7a2 2 0 0 1-2 2h-4a2 2 0 0 1-2-2v-7z") + P("M12 11V8") + P("M12 8c1.4-1 1.4-2.6 0-4-1.4 1.4-1.4 3 0 4z")],
  ["gift card", P("M3.5 8.5h17v9a1.5 1.5 0 0 1-1.5 1.5H5a1.5 1.5 0 0 1-1.5-1.5v-9z") + P("M3.5 11.5h17") + P("M8 8.5c-1.5 0-2.2-1-1.6-1.9.6-.9 2-.5 2.6.6") + P("M8 8.5c1.5 0 2.2-1 1.6-1.9-.6-.9-2-.5-2.6.6")],
  ["mug",      P("M6 7h10v8a4 4 0 0 1-4 4h-2a4 4 0 0 1-4-4V7z") + P("M16 8.5h1.6a2.4 2.4 0 0 1 0 4.8H16")],
  ["towel",    P("M4.5 7h15v4h-15z") + P("M4.5 13h15v4h-15z") + P("M8 7v10")],
  ["basket",   P("M4.5 9h15l-1.5 9a2 2 0 0 1-2 1.6H8a2 2 0 0 1-2-1.6L4.5 9z")],

  // Gadgets
  ["phone",    P("M8 3.5h8A1.5 1.5 0 0 1 17.5 5v14a1.5 1.5 0 0 1-1.5 1.5H8A1.5 1.5 0 0 1 6.5 19V5A1.5 1.5 0 0 1 8 3.5z") + P("M10 17.5h4")],
  ["cable",    P("M8 4v4a4 4 0 0 0 8 0V4") + P("M8 4h2") + P("M14 4h2") + P("M12 12v5a3 3 0 0 1-6 0v-2")],
  ["power",    P("M7 6.5h10a1.5 1.5 0 0 1 1.5 1.5v9a1.5 1.5 0 0 1-1.5 1.5H7A1.5 1.5 0 0 1 5.5 17V8A1.5 1.5 0 0 1 7 6.5z") + P("M11 10.5 9.5 13h3L11 15.5") + P("M8 6.5V5h8v1.5")],
  ["headphone", P("M5 15v-3a7 7 0 0 1 14 0v3") + P("M5 14.5h2.5V19H6a1 1 0 0 1-1-1v-3.5z") + P("M19 14.5h-2.5V19H18a1 1 0 0 0 1-1v-3.5z")],

  // Food
  ["skewer",   P("M12 21V6") + P("M9 9.5h6") + P("M9 12.5h6") + P("M9.5 6.5h5v9h-5z")],
  ["nasi",     P("M4.5 13h15a7.5 7.5 0 0 1-15 0z") + P("M8 13c0-2 1.5-3.5 4-3.5s4 1.5 4 3.5") + P("M3 13h18")],
  ["rice",     P("M4.5 13h15a7.5 7.5 0 0 1-15 0z") + P("M3 13h18")],
  ["cake",     P("M5 12.5h14v6a1.5 1.5 0 0 1-1.5 1.5h-11A1.5 1.5 0 0 1 5 18.5v-6z") + P("M5 16c2 1.2 4 1.2 6 0s4-1.2 6 0 2 .8 2 .8") + P("M12 12.5V9") + P("M12 9c1.3-.9 1.3-2.4 0-3.6-1.3 1.2-1.3 2.7 0 3.6z")],
  ["snack",    P("M6 7h12l-1 13H7L6 7z") + P("M9 7V5h6v2") + P("M8.5 11h7")],

  ["kopi",     P("M6.5 8h8v5a4 4 0 0 1-4 4 4 4 0 0 1-4-4V8z") + P("M14.5 9h1.4a2 2 0 0 1 0 4h-1.4") + P("M7 19h7") + P("M9.5 5.5c0-1 1-1.2 1-2.2")],

  // Second pass: broader words so a specific product still lands on something meaningful.
  // Order still matters — the longest matching keyword wins.
  ["americano", P("M5 8h11v6a5 5 0 0 1-5 5H10a5 5 0 0 1-5-5V8z") + P("M16 9h1.5a2.5 2.5 0 0 1 0 5H16") + P("M8 5.5c0-1 1-1.2 1-2.2")],
  ["tarik",    P("M6 9h10v5a5 5 0 0 1-10 0V9z") + P("M16 10.5h1.4a2 2 0 0 1 0 4H16") + P("M11 6.5l2-2")],
  ["roti",     P("M6 12.5a6 6 0 1 0 12 0 6 6 0 0 0-12 0z") + P("M9 12.5a2 2 0 1 0 4 0 2 2 0 0 0-4 0z")],
  ["coca",     P("M7 5.5h10l-1 13a2 2 0 0 1-2 1.8h-4A2 2 0 0 1 8 18.5l-1-13z") + P("M8 10h8")],
  ["smoothie", P("M6 6h12l-1.5 12a2 2 0 0 1-2 1.8h-5A2 2 0 0 1 7.5 18L6 6z") + P("M12 6V3.5") + P("M12 3.5c2.5 1 3 3 2 4.5")],
  ["espresso", P("M6.5 8h8v5a4 4 0 0 1-4 4 4 4 0 0 1-4-4V8z") + P("M14.5 9h1.4a2 2 0 0 1 0 4h-1.4") + P("M7 19h7")],
  ["pouch",    P("M6 9h12l-1 8a2 2 0 0 1-2 1.8H9A2 2 0 0 1 7 17L6 9z") + P("M9 9V7a3 3 0 0 1 6 0v2")],
  ["trousers", P("M7 3.5h10l-.6 8.5-.9 8h-3l-.5-7h-.4l-.5 7h-3l-.9-8L7 3.5z") + P("M7.4 8.5h9.2")],
  ["jacket",   P("M9 3.5 5 5.5 6.5 9 8.5 8.3V20h7V8.3l2 .7L19 5.5l-4-2-1.2 1.6h-2.6L9 3.5z") + P("M12 9v11")],
  ["skirt",    P("M7 5h10l2 13H5L7 5z") + P("M7 5h10")],
  ["dress",    P("M9.5 3.5h5L15 9l4 10.5H5L9 9l.5-5.5z") + P("M9 9h6")],
  ["blouse",   P("M9 3.5 5 5.5 6.5 9 8.5 8.3V20h7V8.3l2 .7L19 5.5l-4-2-1.2 1.6h-2.6L9 3.5z") + P("M9.5 8h5")],
  ["kurung",   P("M9 3.5 5 5.5 6.5 9 8.5 8.3V20h7V8.3l2 .7L19 5.5l-4-2-1.2 1.6h-2.6L9 3.5z") + P("M8 12h8")],
  ["shawl",    P("M6 5.5h12v13H6z") + P("M9 5.5v13") + P("M12 5.5v13")],
  ["cream",    P("M9 9h6v9a2 2 0 0 1-2 2h-2a2 2 0 0 1-2-2V9z") + P("M9.5 9V6h5v3")],
  ["eye",      P("M3.5 12s3.2-5 8.5-5 8.5 5 8.5 5-3.2 5-8.5 5-8.5-5-8.5-5z") + P("M12 14.2a2.2 2.2 0 1 0 0-4.4 2.2 2.2 0 0 0 0 4.4z")],
  ["nose",     P("M9 4h6l-.6 5.2c1.6 1.3 2.6 3.2 2.6 5.3a5 5 0 0 1-10 0c0-2.1 1-4 2.6-5.3L9 4z")],
  ["scrub",    P("M7 9h10v8a3 3 0 0 1-3 3h-4a3 3 0 0 1-3-3V9z") + P("M9 6.5c1.2-1 2.4-1 3.6 0") + P("M12 6.5V4.5")],
  ["bomb",     P("M12 8.5a5.5 5.5 0 1 1 0 11 5.5 5.5 0 0 1 0-11z") + P("M12 8.5V6") + P("M15 5.5l1.5 1.5")],
  ["hand",     P("M8 12V6.5a1.5 1.5 0 0 1 3 0V11") + P("M11 11V5.5a1.5 1.5 0 0 1 3 0V11") + P("M14 11V7.5a1.5 1.5 0 0 1 3 0V14c0 3.3-2.7 6-6 6h-1c-2 0-3.3-1-4.3-2.5L4 14.5a1.6 1.6 0 0 1 2.6-1.9L8 14")],
  ["cleanser", P("M9 8h6v10a2 2 0 0 1-2 2h-2a2 2 0 0 1-2-2V8z") + P("M9.5 8V5.5h5V8") + P("M8 12h8")],
  ["toner",    P("M9 8h6v10a2 2 0 0 1-2 2h-2a2 2 0 0 1-2-2V8z") + P("M9.5 8V5h5v3") + P("M10.5 3.5h3")],
  ["sunscreen", P("M9 8h6v10a2 2 0 0 1-2 2h-2a2 2 0 0 1-2-2V8z") + P("M12 8V5") + P("M9.5 5h5")],
  ["gloss",    P("M9 13h6v4a2 2 0 0 1-2 2h-2a2 2 0 0 1-2-2v-4z") + P("M11 13V8h2v5") + P("M10.5 8h3")],
  ["brick",    P("M6 5.5h12v13H6z") + P("M6 10h12") + P("M6 14.5h12") + P("M10 5.5V10") + P("M14 10v4.5") + P("M10 14.5v4")],
  ["washi",    P("M12 4a8 8 0 1 1 0 16 8 8 0 0 1 0-16z") + P("M12 8a4 4 0 1 1 0 8 4 4 0 0 1 0-8z") + P("M12 4v4") + P("M12 16v4")],
  ["slime",    P("M8 6h8l1.5 11a2 2 0 0 1-2 2.2H8.5a2 2 0 0 1-2-2.2L8 6z") + P("M10 9.5c1 1 1.4 1 2.4 0")],
  ["placemat", P("M4.5 8.5h15v7h-15z") + P("M4.5 11h15") + P("M4.5 13.5h15")],
  ["wrapping", P("M5 9.5h14v9a1.5 1.5 0 0 1-1.5 1.5h-11A1.5 1.5 0 0 1 5 18.5v-9z") + P("M8 9.5l2 3 2-3 2 3 2-3") + P("M9.5 6.5h5")],
  ["card",     P("M4 7.5h16v11H4z") + P("M4 11h16") + P("M7 15h6")],
  ["bowl",     P("M4 11h16a8 8 0 0 1-16 0z") + P("M3 11h18")],
  ["planter",  P("M7 10h10l-1.5 8a2 2 0 0 1-2 1.7h-3A2 2 0 0 1 8.5 18L7 10z") + P("M9 10c0-3 1.5-5 3-5s3 2 3 5")],
  ["plate",    P("M12 4a8 8 0 1 1 0 16 8 8 0 0 1 0-16z") + P("M12 7.5a4.5 4.5 0 1 1 0 9 4.5 4.5 0 0 1 0-9z")],
  ["runner",   P("M4 9h16v6H4z") + P("M7 9v6") + P("M12 9v6") + P("M17 9v6")],
  ["charger",  P("M8 7h8v6H8z") + P("M10 13v2.5a1 1 0 0 0 1 1h2a1 1 0 0 0 1-1V13") + P("M12 16.5V20")],
  ["cleaner",  P("M8 7h8v11a2 2 0 0 1-2 2h-4a2 2 0 0 1-2-2V7z") + P("M9.5 4.5h5v2.5h-5z")],
  ["earbuds",  P("M7 11a3 3 0 1 1 3 3h1a1 1 0 0 0 1-1v-1.5") + P("M14 11a3 3 0 1 0-3 3h-1a1 1 0 0 1-1-1v-1.5") + P("M12 11.5v-2")],
  ["protector", P("M6 3.5h12v17H6z") + P("M8.5 6.5h7v11h-7z")],
  ["cloth",    P("M6 6h12v12H6z") + P("M6 12h12") + P("M9 6v12") + P("M15 6v12")],
  ["satay",    P("M12 21V7") + P("M9.5 8h5v9h-5z") + P("M9 12h6")],
  ["kuih",     P("M6 12.5a6 6 0 1 0 12 0 6 6 0 0 0-12 0z") + P("M9.5 12.5a2.5 2.5 0 1 0 5 0 2.5 2.5 0 0 0-5 0z")],
  ["fried",    P("M7 11h10v7a2 2 0 0 1-2 2H9a2 2 0 0 1-2-2v-7z") + P("M9 11c0-2 1.5-3.5 3-3.5S15 9 15 11")],
  ["nugget",   P("M6 12c0-2.5 2-4.5 4.5-4.5S15 9.5 15 12s-2 4.5-4.5 4.5S6 14.5 6 12z")],
  ["fries",    P("M8 9h8l-1 10H9L8 9z") + P("M9.5 9V5.5") + P("M12 9V4.5") + P("M14.5 9V6")],
  ["dessert",  P("M7 13h10l-1.5 6a2 2 0 0 1-2 1.6h-3a2 2 0 0 1-2-1.6L7 13z") + P("M8 10h8l-1 3H9l-1-3z") + P("M12 10V7.5") + P("M12 7.5c1.2-.8 1.2-2.1 0-3.2-1.2 1.1-1.2 2.4 0 3.2z")],
  ["popcorn",  P("M6 11h12l-1.5 8a2 2 0 0 1-2 1.6h-5A2 2 0 0 1 7.5 19L6 11z") + P("M7 11a1.8 1.8 0 1 1 3 0 1.8 1.8 0 0 1 3 0 1.8 1.8 0 0 1 3 0 1.8 1.8 0 0 1 3 0")],
];

// Words that should never win on their own — "set", "small", "large" describe, they don't identify.
const STOP = /\b(set|small|large|medium|pack|2|3|m|large|mini|the|of)\b/g;

function icon(name) {
  const n = String(name || "").toLowerCase();
  // Longest keyword first, so "cold brew" beats "brew" and "iced tea" beats "tea".
  const hit = SHAPES
    .map(([k, d]) => [k, d])
    .filter(([k]) => n.includes(k))
    .sort((a, b) => b[0].length - a[0].length)[0];
  const body = hit ? hit[1] : P("M4.5 8h15v11a2 2 0 0 1-2 2h-11a2 2 0 0 1-2-2V8z") + P("M4.5 8 12 3l7.5 5") + P("M9.5 21v-6h5v6");
  return `<svg class="ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${body}</svg>`;
}

if (typeof window !== "undefined") window.icon = icon;
if (typeof module !== "undefined") module.exports = { icon, SHAPES };
