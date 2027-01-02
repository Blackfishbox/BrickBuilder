import { memo } from "react";
import type { BuilderDocument } from "./model";
import type { InstructionPart } from "../instructions/parts";
import PartPicture from "../parts/PartPicture";

export interface GroupSelectionTarget {
  id: string;
  number: string;
  name: string;
  colorName: string;
  colorHex: string;
  searchText: string;
  imageEntry: InstructionPart;
}

interface Props {
  target: GroupSelectionTarget;
  document: BuilderDocument;
  checked: boolean;
  /** Keep this function stable, so that only changed rows are drawn again. */
  onChange: (checked: boolean, id: string) => void;
  /** Position within a list that only draws the rows in view. */
  top?: number;
}

function GroupSelectionItem({ target, document, checked, onChange, top }: Props) {
  return (
    <label className="rotation-selection-item" data-testid={`group-selection-item-${target.id}`}
      data-target-id={target.id} style={top === undefined ? undefined : { top }}>
      <input type="checkbox" checked={checked} onChange={event => onChange(event.target.checked, target.id)} />
      <PartPicture document={document} entry={target.imageEntry} number={target.number}
        testId={`group-selection-preview-${target.id}`} />
      <span className="rotation-selection-copy">
        <strong>{target.number} · {target.name}</strong>
        <small>
          <i aria-hidden="true" style={{ backgroundColor: target.colorHex }} />
          {target.colorName}
        </small>
      </span>
    </label>
  );
}

export default memo(GroupSelectionItem);
