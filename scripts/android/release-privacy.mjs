const fields = [
  { key: "PRIVACY_CONTROLLER_NAME", placeholder: "[Name des Verantwortlichen]" },
  { key: "PRIVACY_CONTROLLER_CO", placeholder: "[c/o Zeile]", optional: true },
  { key: "PRIVACY_CONTROLLER_STREET", placeholder: "[Straße und Hausnummer]" },
  { key: "PRIVACY_CONTROLLER_POSTAL_CITY", placeholder: "[Postleitzahl und Ort]" },
  { key: "PRIVACY_CONTROLLER_COUNTRY", placeholder: "[Land]" },
];

const escapeHtml = value => value.replace(/[&<>"']/g, character => ({
  "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
})[character]);

/** Only generated release assets receive personal data; never mutate the source. */
export function renderReleasePrivacy(template, environment) {
  let result = template;
  for (const { key, placeholder, optional = false } of fields) {
    const value = environment[key]?.trim();
    if (!value && optional) {
      const optionalLine = `<span data-privacy-controller-co>${placeholder}</span><br>`;
      if (result.split(optionalLine).length !== 2) {
        throw new Error(`Expected exactly one privacy placeholder for ${key}`);
      }
      result = result.replace(optionalLine, "");
      continue;
    }
    if (!value || value.length > 300 || /[\u0000-\u001f\u007f]/.test(value) ||
        /^\[.*\]$/.test(value)) {
      // Never include a supplied value in logs or exceptions.
      throw new Error(`Missing or invalid release secret: ${key}`);
    }
    if (result.split(placeholder).length !== 2) {
      throw new Error(`Expected exactly one privacy placeholder for ${key}`);
    }
    result = result.replace(placeholder, () => escapeHtml(value));
  }
  return result;
}
