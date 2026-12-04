import { useEffect, useState } from "react";
import type { CSSProperties, InputHTMLAttributes, ReactNode } from "react";
import { useAppStore } from "../store/appStore";
import { useSectionOpen } from "../utils/sectionOpenMemory";
import type {
  AssignmentStatus,
  PathType,
  RFMaterial,
  RFMaterialLibrary,
  Severity,
  Vec4,
} from "../types/api";

/** All result kinds that carry a computed-at epoch (see appStore.resultEpochs).
 *  Superset of the union in ResultExplorer's local StaleChip; kept here so
 *  panels outside ResultExplorer (SolverControls, ...) can flag staleness for
 *  the radio-map / scenario results too. */
export type ResultKind =
  | "paths"
  | "channel"
  | "trajectory"
  | "beamforming"
  | "mesh_radio_map"
  | "radio_map"
  | "scenario"
  | "sensing"
  | "isac"
  | "sensing_coverage";

/** "Scene changed since this was computed" badge. Mirrors ResultExplorer's
 *  StaleChip (same class/markup) but covers every result kind, so it can mount
 *  next to the radio-map and scenario controls that live outside that file. */
export function EpochStaleChip({ kind }: { kind: ResultKind }) {
  const sceneEpoch = useAppStore((st) => st.sceneEpoch);
  const at = useAppStore((st) => st.resultEpochs[kind]);
  if (at === undefined || at === sceneEpoch) return null;
  return (
    <span
      className="stale-chip"
      title="The scene was edited after this result was computed — re-run to refresh"
    >
      ⚠ stale
    </span>
  );
}

/** Lightweight collapsible wrapper (no index.css dependency): a header row that
 *  toggles its children. Inline-styled to stay self-contained. */
export function Collapsible({
  title,
  defaultOpen = false,
  meta,
  rememberAs,
  children,
}: {
  title: string;
  defaultOpen?: boolean;
  /** Muted text after the title, visible while collapsed (e.g. a count). */
  meta?: ReactNode;
  /** Session-memory key: the open flag then survives an unmount (a mode-tab
   *  round trip), see utils/sectionOpenMemory.ts. Without it, local state. */
  rememberAs?: string;
  children: ReactNode;
}) {
  const [open, toggle] = useSectionOpen(rememberAs, defaultOpen);
  return (
    <div style={{ marginTop: 10 }}>
      {/* A real button (not a clickable div): reachable with Tab, operated
          with Enter / Space, announced as expandable. The inline style undoes
          the global button chrome so it still reads as a section header. */}
      <button
        type="button"
        aria-expanded={open}
        // Show me target (first-run checklist): the memory key, else the title.
        data-seam-target={rememberAs ?? `results:${title}`}
        onClick={toggle}
        style={{
          cursor: "pointer",
          userSelect: "none",
          fontWeight: 600,
          display: "flex",
          alignItems: "center",
          gap: 6,
          width: "100%",
          textAlign: "left",
          background: "transparent",
          border: "none",
          padding: 0,
          color: "inherit",
        }}
      >
        <span aria-hidden="true" style={{ fontSize: "0.8em", opacity: 0.7 }}>{open ? "▾" : "▸"}</span>
        {title}
        {meta != null && (
          <span style={{ fontWeight: 400, fontSize: "0.85em", opacity: 0.7 }}>{meta}</span>
        )}
      </button>
      {open && <div style={{ marginTop: 8 }}>{children}</div>}
    </div>
  );
}

/** type="number" input that keeps unparseable partial text ("-", "1e", "")
 *  to itself: the parent only ever sees finite numbers. Mapping "-" to 0 would
 *  make React write "0" back, so editing -60 to -45 ended at +45. Clamp on
 *  commit (`onBlur`), never per keystroke: a live clamp turns "0" of "0.5"
 *  into the minimum mid-edit. With `clamp`, an out-of-range value stays local
 *  until blur, which commits the clamped value, so the parent never sees one
 *  (for values that feed the store directly). */
export function NumericInput({
  value,
  onChange,
  onBlur,
  clamp,
  display,
  ...rest
}: {
  value: number;
  onChange: (v: number) => void;
  onBlur?: () => void;
  clamp?: (v: number) => number;
  /** How a value that did not come from typing is shown (default String).
   *  Leaving the field with that text untouched commits nothing. */
  display?: (v: number) => string;
} & Omit<InputHTMLAttributes<HTMLInputElement>, "value" | "onChange" | "onBlur" | "type">) {
  const show = display ?? String;
  // The raw text; a partial "-" reads back as "" and stays "" here, so React
  // leaves the browser's own "-" alone.
  const [text, setText] = useState(show(value));
  useEffect(() => {
    setText((t) => (t.trim() !== "" && Number(t) === value ? t : show(value)));
    // `show` is a display rule, not an input: only a new value re-shows.
  }, [value]);
  return (
    <input
      {...rest}
      type="number"
      value={text}
      onChange={(e) => {
        const t = e.target.value;
        setText(t);
        const v = Number(t);
        if (t.trim() !== "" && Number.isFinite(v) && (!clamp || clamp(v) === v)) onChange(v);
      }}
      onBlur={() => {
        // A displayed (rounded) value the user did not edit stays as it is.
        if (display && text === display(value)) {
          onBlur?.();
          return;
        }
        const v = Number(text);
        const committed =
          clamp && text.trim() !== "" && Number.isFinite(v) ? clamp(v) : value;
        if (committed !== value) onChange(committed);
        setText(String(committed));
        onBlur?.();
      }}
    />
  );
}

export const ACCENT = "#4fc3f7";

// AODT-like viewer path palette (guide section 17): LOS cyan, reflection
// magenta, diffraction orange. Single source of truth for the 3D viewer,
// the results table, and the scatter plot.
export const PATH_COLORS: Record<PathType, string> = {
  los: "#00e5ff",
  reflection: "#ff00ff",
  diffraction: "#ff9800",
  scattering: "#00e676",
  transmission: "#ff80ab",
  mixed: "#b0bec5",
  // Sionna RT's own SENSING_COLOR (1.0, 0.8, 0.2).
  sensing: "#ffcc33",
};

export const SELECTED_PATH_COLOR = "#ffee58";

export const STATUS_COLORS: Record<AssignmentStatus, string> = {
  unassigned: "#ff9800",
  rule_suggested: "#ffd54f",
  rule_assigned: "#9ccc65",
  ai_suggested: "#ffd54f",
  user_confirmed: "#66bb6a",
  measurement_calibrated: "#29b6f6",
  rejected: "#e57373",
};

export const SEVERITY_COLORS: Record<Severity, string> = {
  error: "#ef5350",
  warning: "#ffb74d",
  info: "#4fc3f7",
};

export function Swatch({ color, size = 12 }: { color: string; size?: number }) {
  return (
    <span
      className="swatch"
      style={{ background: color, width: size, height: size }}
      title={color}
    />
  );
}

export function StatusDot({ status }: { status: AssignmentStatus }) {
  return <span className="dot" title={status} style={{ background: STATUS_COLORS[status] }} />;
}

export function StatusBadge({ status }: { status: AssignmentStatus }) {
  return (
    <span className="badge" style={{ borderColor: STATUS_COLORS[status], color: STATUS_COLORS[status] }}>
      {status.replace(/_/g, " ")}
    </span>
  );
}

export function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="kv-row">
      <span className="kv-label">{label}</span>
      <span className="kv-value">{children}</span>
    </div>
  );
}

export function materialById(
  library: RFMaterialLibrary | null,
  id: string | null | undefined,
): RFMaterial | null {
  if (!library || !id) return null;
  return library.materials.find((m) => m.id === id) ?? null;
}

export function rgbaToCss(rgba: Vec4 | null | undefined): string | null {
  if (!rgba) return null;
  const [r, g, b, a] = rgba;
  return `rgba(${Math.round(r * 255)}, ${Math.round(g * 255)}, ${Math.round(b * 255)}, ${a})`;
}

export function formatVec(v: readonly number[], digits = 2): string {
  return `(${v.map((x) => x.toFixed(digits)).join(", ")})`;
}

/** Material dropdown shared by the inspector, AI edit action, and editors. */
export function MaterialSelect({
  library,
  value,
  placeholder,
  onSelect,
  disabled = false,
}: {
  library: RFMaterialLibrary | null;
  value: string | null;
  placeholder: string;
  onSelect: (materialId: string) => void;
  disabled?: boolean;
}) {
  const current = materialById(library, value);
  return (
    <span className="mat-select">
      <Swatch color={current?.preview_color ?? "#3a4450"} />
      <select
        value={value ?? ""}
        disabled={disabled || !library}
        onChange={(e) => {
          if (e.target.value) onSelect(e.target.value);
        }}
      >
        <option value="" disabled>
          {placeholder}
        </option>
        {(library?.materials ?? []).map((m) => (
          <option key={m.id} value={m.id}>
            {m.display_name} ({m.id})
          </option>
        ))}
      </select>
    </span>
  );
}

/** A borderless glyph button (▸ / ▾ / ×) in a card header: the Getting
 *  started and Next steps cards. */
export const GLYPH_BUTTON: CSSProperties = {
  background: "transparent",
  border: "none",
  padding: "0 4px",
  color: "inherit",
  cursor: "pointer",
};
