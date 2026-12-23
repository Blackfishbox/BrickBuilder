import { useState } from "react";
import { useI18n } from "@/i18n/I18nProvider";
import { groupParentOptions, type GroupView } from "./groups";

export interface GroupManagement {
  create(name: string, partIds: readonly string[]): void;
  rename(id: string, name: string): void;
  move(id: string, parentId: string | null): void;
  addParts(id: string, partIds: readonly string[]): void;
  removeParts(id: string, partIds: readonly string[]): void;
  ungroup(id: string): void;
  setLocked(id: string, locked: boolean): void;
}

export function GroupCreator({ groups, selectedPartIds, management }: {
  groups: readonly GroupView[]; selectedPartIds: ReadonlySet<string>; management: GroupManagement;
}) {
  const { t } = useI18n();
  const existingNames = new Set(groups.map(group => group.name));
  const nextIndex = Array.from({ length: groups.length + 1 }, (_, index) => index + 1)
    .find(index => !existingNames.has(t("submodels.defaultName", { index }))) ?? groups.length + 1;
  return <div className="group-form">
    <button type="button" disabled={!selectedPartIds.size} data-testid="button-group-create"
      onClick={() => {
        if (selectedPartIds.size) {
          management.create(t("submodels.defaultName", { index: nextIndex }), [...selectedPartIds]);
        }
      }}>
      {t("submodels.create", { count: selectedPartIds.size })}
    </button>
  </div>;
}

export default function GroupEditor({ group, groups, selectedPartIds, management }: {
  group: GroupView; groups: readonly GroupView[]; selectedPartIds: ReadonlySet<string>; management: GroupManagement;
}) {
  const { t } = useI18n();
  const [name, setName] = useState(group.name);
  if (group.protected) return <p className="group-editor" data-testid={`text-group-locked-${group.id}`}>
    {t(group.locked ? "submodels.lockedHint" : "submodels.lockedByParent")}
  </p>;
  const selection = [...selectedPartIds];
  const members = new Set(group.partIds);
  return <div className="group-editor" data-testid={`editor-group-${group.id}`}>
    <form className="group-form" onSubmit={event => { event.preventDefault(); management.rename(group.id, name); }}>
      <input type="text" value={name} maxLength={256} onChange={event => setName(event.target.value)}
        aria-label={t("submodels.name")} data-testid={`input-group-name-${group.id}`} />
      <button type="submit" disabled={!name.trim() || name.trim() === group.name}
        data-testid={`button-group-rename-${group.id}`}>{t("submodels.rename")}</button>
    </form>
    <label className="group-parent">{t("submodels.parent")}
      <select value={group.parentId ?? ""} onChange={event => management.move(group.id, event.target.value || null)}
        data-testid={`select-group-parent-${group.id}`}>
        <option value="">{t("submodels.topLevel")}</option>
        {groupParentOptions(groups, group.id).map(option =>
          <option key={option.id} value={option.id}>{`${"– ".repeat(option.depth)}${option.name}`}</option>)}
      </select>
    </label>
    <div className="group-actions">
      <button type="button" disabled={!selection.some(id => !members.has(id))}
        onClick={() => management.addParts(group.id, selection)}
        data-testid={`button-group-add-${group.id}`}>{t("submodels.addSelection")}</button>
      <button type="button" disabled={!selection.some(id => members.has(id))}
        onClick={() => management.removeParts(group.id, selection)}
        data-testid={`button-group-remove-${group.id}`}>{t("submodels.removeSelection")}</button>
      <button type="button" onClick={() => management.ungroup(group.id)}
        data-testid={`button-group-ungroup-${group.id}`}>{t("submodels.ungroup")}</button>
    </div>
  </div>;
}
