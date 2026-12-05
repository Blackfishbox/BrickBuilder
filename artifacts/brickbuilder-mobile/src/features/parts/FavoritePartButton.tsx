import { Star } from "lucide-react";
import { useI18n } from "@/i18n/I18nProvider";
import type { LibraryPart } from "./types";

type Props = {
  part: LibraryPart;
  favorite: boolean;
  onToggle: (part: LibraryPart) => void;
  testId?: string;
};

export default function FavoritePartButton({ part, favorite, onToggle, testId }: Props) {
  const { t } = useI18n();
  const label = t(favorite ? "parts.removeFavorite" : "parts.addFavorite", {
    name: part.name,
    id: part.ldrawId,
  });
  return (
    <button
      type="button"
      className={`plib-favorite-toggle${favorite ? " is-favorite" : ""}`}
      aria-label={label}
      aria-pressed={favorite}
      title={label}
      data-testid={testId}
      onClick={() => onToggle(part)}
    >
      <Star size={17} aria-hidden="true" />
    </button>
  );
}
