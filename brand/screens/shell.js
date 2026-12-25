// Header shared by both screens: the sign, the two places that exist, the theme switch.
const ICON = {
  match: '<path d="M4 9h16M4 15h16"/>',
  rights: '<circle cx="8" cy="15" r="4"/><path d="M11 12l8-8M16 7l3 3"/>',
  check: '<path d="M4 12l5 5L20 6"/>',
  stop: '<path d="M6 6l12 12M18 6L6 18"/>',
  theme: '<circle cx="12" cy="12" r="8"/><path d="M12 4v16a8 8 0 000-16z" fill="currentColor"/>',
  next: '<path d="M9 5l7 7-7 7"/>',
};
const icon = (name) => `<svg class="i" viewBox="0 0 24 24" aria-hidden="true">${ICON[name]}</svg>`;
const SIGN = '<svg viewBox="3 0 10 16" aria-hidden="true"><path d="M4 0H12Q13 0 13 1V6H11L8 10L5 6H3V1Q3 0 4 0Z"/><path d="M3 8H5L8 12L11 8H13V15Q13 16 12 16H4Q3 16 3 15Z"/></svg>';
const here = document.body.dataset.screen;
document.querySelector("header").innerHTML =
  `<a class="brand" href="match.html">${SIGN}samecount</a><nav aria-label="Main">` +
  [["match", "Match"], ["rights", "Rights"]].map(([id, label]) =>
    `<a href="${id}.html"${id === here ? ' aria-current="page"' : ""}>${icon(id)}<span>${label}</span></a>`).join("") +
  `</nav><button class="theme" aria-label="Switch light or dark">${icon("theme")}</button>`;
const root = document.documentElement;
const asked = new URLSearchParams(location.search).get("theme");
if (asked) root.dataset.theme = asked;
document.querySelector(".theme").onclick = () => {
  const dark = root.dataset.theme ? root.dataset.theme === "dark" : matchMedia("(prefers-color-scheme: dark)").matches;
  root.dataset.theme = dark ? "light" : "dark";
};
