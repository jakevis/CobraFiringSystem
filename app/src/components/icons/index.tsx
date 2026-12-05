/**
 * Cobra Bridge icon set: domain glyphs drawn for this app (no brand marks).
 *
 * One style: 24 pt grid, 1.85 pt rounded strokes, drawn in `currentColor`
 * (the `color` prop). `filled` adds a soft tonal fill to the main body, for
 * selected tab states. Kept simple enough to read at 20-28 pt.
 */
import type { ComponentType, ReactNode } from "react";
import Svg, { Circle, G, Line, Path, Polygon, Polyline, Rect } from "react-native-svg";

export interface IconProps {
  size?: number;
  color?: string;
  filled?: boolean;
}

export type CustomIcon = ComponentType<IconProps>;

const TONE = { fill: "currentColor", fillOpacity: 0.24 } as const;
const SOLID = { fill: "currentColor", stroke: "none" } as const;

function Base({ size = 24, color = "#fff", children }: { size?: number; color?: string; children: ReactNode }) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" color={color} fill="none">
      <G stroke="currentColor" strokeWidth={1.85} strokeLinecap="round" strokeLinejoin="round" fill="none">
        {children}
      </G>
    </Svg>
  );
}

const tone = (filled?: boolean) => (filled ? TONE : {});

/** Firing remote: handheld box with antenna and a button grid. */
export function RemoteIcon({ size, color, filled }: IconProps) {
  return (
    <Base size={size} color={color}>
      <Rect x={5.5} y={7.5} width={13} height={14} rx={2.5} {...tone(filled)} />
      <Path d="M15 7.5 17 2.5" />
      <Line x1={8.5} y1={10.5} x2={15.5} y2={10.5} />
      {[9, 12, 15].map((x) => [14.5, 18].map((y) => <Circle key={`${x}-${y}`} cx={x} cy={y} r={1.05} {...SOLID} />))}
    </Base>
  );
}

/** Firing module: case with a handle and two rows of terminals. */
export function ModuleIcon({ size, color, filled }: IconProps) {
  return (
    <Base size={size} color={color}>
      <Path d="M9 6.5V4.5h6v2" />
      <Rect x={2.75} y={6.5} width={18.5} height={13.5} rx={2.5} {...tone(filled)} />
      {[7, 10.33, 13.67, 17].map((x) => [11, 15.5].map((y) => <Circle key={`${x}-${y}`} cx={x} cy={y} r={1.1} {...SOLID} />))}
    </Base>
  );
}

/** Cue terminal / e-match igniter: head with two leads. */
export function IgniterIcon({ size, color, filled }: IconProps) {
  return (
    <Base size={size} color={color}>
      <Path d="M12 2.75c1.7 0 3 1.4 3 3.1 0 1.6-1.3 2.65-3 2.65s-3-1.05-3-2.65c0-1.7 1.3-3.1 3-3.1Z" {...tone(filled)} />
      <Path d="M12 8.5v3.5" />
      <Path d="M12 12c0 3-4 3.5-4 6.5v2.75" />
      <Path d="M12 12c0 3 4 3.5 4 6.5v2.75" />
    </Base>
  );
}

/** Clip-on / hot-wire igniter: a heating wire between two posts. */
export function ClipIgniterIcon({ size, color, filled }: IconProps) {
  return (
    <Base size={size} color={color}>
      <Rect x={3} y={15} width={4} height={6} rx={1} {...tone(filled)} />
      <Rect x={17} y={15} width={4} height={6} rx={1} {...tone(filled)} />
      <Polyline points="5,15 5,12 7.5,7 10,12 12.5,7 15,12 17.5,7 19,10 19,15" />
    </Base>
  );
}

/** Continuity: a closed loop of two links. */
export function ContinuityIcon({ size, color, filled }: IconProps) {
  return (
    <Base size={size} color={color}>
      <Rect x={2.5} y={8} width={11.5} height={8} rx={4} {...tone(filled)} />
      <Rect x={10} y={8} width={11.5} height={8} rx={4} />
    </Base>
  );
}

const ray = (cx: number, cy: number, r1: number, r2: number, a: number) => {
  const rad = (a * Math.PI) / 180;
  return { x1: cx + r1 * Math.cos(rad), y1: cy + r1 * Math.sin(rad), x2: cx + r2 * Math.cos(rad), y2: cy + r2 * Math.sin(rad) };
};

/** Fired cue: a burst. */
export function FiredIcon({ size, color, filled }: IconProps) {
  return (
    <Base size={size} color={color}>
      {[0, 45, 90, 135, 180, 225, 270, 315].map((a) => (
        <Line key={a} {...ray(12, 12, a % 90 === 0 ? 4.5 : 4, a % 90 === 0 ? 9.5 : 8, a)} />
      ))}
      <Circle cx={12} cy={12} r={2} {...(filled ? SOLID : {})} />
    </Base>
  );
}

/** Firework: a burst over its trail (Fire tab). */
export function FireworkIcon({ size, color, filled }: IconProps) {
  const angles = [-90, -45, 0, 45, 135, 180, 225];
  return (
    <Base size={size} color={color}>
      {angles.map((a) => (
        <Line key={a} {...ray(12, 9, 2.6, 6, a)} />
      ))}
      {angles.map((a) => {
        const p = ray(12, 9, 0, 8.3, a);
        return <Circle key={`d${a}`} cx={p.x2} cy={p.y2} r={1} {...SOLID} />;
      })}
      <Circle cx={12} cy={9} r={1.3} {...(filled ? SOLID : {})} />
      <Path d="M12 14.5v1.5M12 18.5v1M12 22v0.25" />
    </Base>
  );
}

/** Script / timeline: events on a time line. */
export function ScriptIcon({ size, color, filled }: IconProps) {
  return (
    <Base size={size} color={color}>
      <Line x1={5} y1={3} x2={5} y2={21} />
      {[6, 12, 18].map((y) => (
        <G key={y}>
          <Circle cx={5} cy={y} r={1.9} fill={filled ? "currentColor" : "#00000000"} />
          <Line x1={9.5} y1={y} x2={y === 12 ? 17 : 20.5} y2={y} />
        </G>
      ))}
    </Base>
  );
}

/** Key switch in TEST: key turned left, hollow marker. */
export function KeyTestIcon({ size, color, filled }: IconProps) {
  return (
    <Base size={size} color={color}>
      <Circle cx={12} cy={13} r={8} {...tone(filled)} />
      <Line x1={8.6} y1={9.6} x2={15.4} y2={16.4} strokeWidth={3} />
      <Circle cx={4.2} cy={4.2} r={1.6} />
      <Path d="M2.5 13h1M20.5 13h1" />
    </Base>
  );
}

/** Key switch in ARM: key turned right, solid marker and warning dot. */
export function KeyArmIcon({ size, color, filled }: IconProps) {
  return (
    <Base size={size} color={color}>
      <Circle cx={12} cy={13} r={8} {...tone(filled)} />
      <Line x1={15.4} y1={9.6} x2={8.6} y2={16.4} strokeWidth={3} />
      <Polygon points="19.8,2.2 22,6.2 17.6,6.2" {...SOLID} />
      <Circle cx={12} cy={13} r={1.2} {...SOLID} />
    </Base>
  );
}

/** Signal: four rising bars. */
export function SignalIcon({ size, color, filled }: IconProps) {
  return (
    <Base size={size} color={color}>
      {[0, 1, 2, 3].map((i) => (
        <Rect key={i} x={3 + i * 5} y={20 - (4 + i * 4)} width={3} height={4 + i * 4} rx={1} {...(filled || i < 3 ? TONE : {})} />
      ))}
    </Base>
  );
}

/** Battery pair: two cells, each with a level. */
export function BatteryPairIcon({ size, color, filled }: IconProps) {
  return (
    <Base size={size} color={color}>
      <Rect x={2.5} y={4.5} width={16} height={6.5} rx={1.75} {...tone(filled)} />
      <Rect x={2.5} y={13} width={16} height={6.5} rx={1.75} {...tone(filled)} />
      <Path d="M21 6.75v2M21 15.25v2" />
      <Rect x={5} y={7} width={9} height={1.5} rx={0.5} {...SOLID} />
      <Rect x={5} y={15.5} width={4.5} height={1.5} rx={0.5} {...SOLID} />
    </Base>
  );
}

/** Channel: a hash. */
export function ChannelIcon({ size, color }: IconProps) {
  return (
    <Base size={size} color={color}>
      <Path d="M9.5 3.5 7.5 20.5M16.5 3.5l-2 17M4 9h16.5M3.5 15H20" />
    </Base>
  );
}

/** Bridge device: a small board with a USB plug. */
export function BridgeIcon({ size, color, filled }: IconProps) {
  return (
    <Base size={size} color={color}>
      <Rect x={2.5} y={7} width={13} height={11} rx={1.75} {...tone(filled)} />
      <Rect x={5.5} y={10} width={4.5} height={4.5} rx={0.75} />
      <Path d="M12.75 10v.01M12.75 14.5v.01" />
      <Rect x={15.5} y={10} width={3.5} height={5} rx={0.75} />
      <Path d="M19 12.5h2.5" />
      <Path d="M6 7V4.5M9.5 7V4.5" />
    </Base>
  );
}

/** Stop: an octagon with a bar. */
export function StopIcon({ size, color, filled }: IconProps) {
  return (
    <Base size={size} color={color}>
      <Polygon points="8.3,3 15.7,3 21,8.3 21,15.7 15.7,21 8.3,21 3,15.7 3,8.3" {...tone(filled)} />
      <Line x1={8} y1={12} x2={16} y2={12} strokeWidth={2.4} />
    </Base>
  );
}

/** Rehearse: play inside a dashed circle. */
export function RehearseIcon({ size, color, filled }: IconProps) {
  return (
    <Base size={size} color={color}>
      <Circle cx={12} cy={12} r={9.25} strokeDasharray="2.6 2.4" />
      <Path d="M10 8.25 16 12l-6 3.75Z" {...(filled ? SOLID : {})} />
    </Base>
  );
}

/** Refresh modules: a module inside circling arrows. */
export function RefreshModulesIcon({ size, color, filled }: IconProps) {
  return (
    <Base size={size} color={color}>
      <Path d="M4 12a8 8 0 0 1 13.66-5.66" />
      <Polyline points="17.8,2.6 17.8,6.4 14,6.4" />
      <Path d="M20 12a8 8 0 0 1-13.66 5.66" />
      <Polyline points="6.2,21.4 6.2,17.6 10,17.6" />
      <Rect x={9} y={9.5} width={6} height={5} rx={1} {...tone(filled)} />
    </Base>
  );
}

/** Restart: a power symbol. */
export function RestartIcon({ size, color, filled }: IconProps) {
  return (
    <Base size={size} color={color}>
      <Path d="M7.05 6.5a8 8 0 1 0 9.9 0" {...tone(filled)} />
      <Line x1={12} y1={3} x2={12} y2={11} />
    </Base>
  );
}

/** Every icon, for the gallery. */
export const ICONS: { name: string; Icon: CustomIcon }[] = [
  { name: "Remote", Icon: RemoteIcon },
  { name: "Module", Icon: ModuleIcon },
  { name: "Igniter (e-match)", Icon: IgniterIcon },
  { name: "Clip-on igniter", Icon: ClipIgniterIcon },
  { name: "Continuity", Icon: ContinuityIcon },
  { name: "Fired", Icon: FiredIcon },
  { name: "Firework", Icon: FireworkIcon },
  { name: "Script", Icon: ScriptIcon },
  { name: "Key TEST", Icon: KeyTestIcon },
  { name: "Key ARM", Icon: KeyArmIcon },
  { name: "Signal", Icon: SignalIcon },
  { name: "Battery pair", Icon: BatteryPairIcon },
  { name: "Channel", Icon: ChannelIcon },
  { name: "Bridge", Icon: BridgeIcon },
  { name: "Stop", Icon: StopIcon },
  { name: "Rehearse", Icon: RehearseIcon },
  { name: "Refresh modules", Icon: RefreshModulesIcon },
  { name: "Restart", Icon: RestartIcon },
];
