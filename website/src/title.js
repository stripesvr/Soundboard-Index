export const MAX_TITLE = 60;

// Titles end up in SoundIndex.txt (one "Name;URL" per line) and as file names in mod menus.
// A ";" or a line break could add a fake entry to the index, and "../" could make a menu save
// outside its folder, so none of those get through.
export function cleanTitle(raw) {
  if (typeof raw !== "string") return "";
  const title = raw
    .slice(0, 500)
    .normalize("NFC")
    .replace(/[\p{Cc}\p{Zl}\p{Zp}]/gu, " ")
    .replace(/[\p{Cf}\p{Cs}\p{Co}\p{Cn}]/gu, "")
    .replace(/[\\/|]/g, "-")
    .replace(/;/g, ",")
    .replace(/"/g, "'")
    .replace(/[:*?<>]/g, "")
    .replace(/\s+/g, " ");
  return [...title].slice(0, MAX_TITLE).join("").replace(/^[\s.]+|[\s.]+$/g, "");
}
