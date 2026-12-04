// OpenToonz SCENE AUTHORING — writes the .tnz scene + project files tcomposer renders.
//
// OpenToonz scenes are its own XML dialect (TOStream/TIStream, toonz/sources/common/tstream). This
// writer emits exactly the subset the loaders in OpenToonz 1.8 read (verified against
// toonzscene.cpp loadTnzFile, txsheet.cpp, txshlevelcolumn.cpp, tstageobject(tree).cpp,
// tdoubleparam.cpp / tdoublekeyframe.cpp, fxdag.cpp, sceneproperties.cpp, tproject.cpp) and was
// proven by a real headless tcomposer render on the operator's Mac. Shapes that matter:
//   • a scene must sit under a folder with scenes.xml pointing at its project, whose file is
//     <projectFolder>/<projectFolderName>_otprj.xml — else tcomposer exits "Couldn't find the project";
//   • stage-object children (<parent>) are open/close pairs, never self-closing (the loader calls
//     matchEndTag after each child, so a self-closing <parent/> eats the enclosing </pegbar>);
//   • persist objects are written once with id='N' and referenced later by a self-closing tag;
//   • the output fx must be wired to the xsheet fx, and every column fx must be in <terminal>,
//     or the render is empty.
// Pure string building: deterministic for a given spec.

import type { ChannelKey } from './sprite-rig.js';

export const OPENTOONZ_SCENE_VERSION = '71.1';
/** Project folder name; OpenToonz derives the project file name from it. */
export const OPENTOONZ_PROJECT_DIRNAME = 'otproject';
export const OPENTOONZ_PROJECT_FILENAME = `${OPENTOONZ_PROJECT_DIRNAME}_otprj.xml`;
/** TRenderSettings::ClosestPixel_FilterResampleQuality — keeps pixel-art edges hard when parts rotate. */
export const RESAMPLE_CLOSEST_PIXEL = 112;

export interface SceneChannel {
  /** Constant value (stage units: inches for x/y, degrees for rot). */
  default: number;
  /** Ease-in/out keyframes; OpenToonz interpolates between them. */
  keys?: ChannelKey[];
}

export interface SceneColumn {
  /** Level name — [a-z0-9_] only (it is read back as a bare token). */
  levelName: string;
  /** Level path as OpenToonz sees it, e.g. "+extras/knight_torso..png" (".." = frame-numbered sequence). */
  levelPath: string;
  /** Level dpi (part pixels per stage inch). */
  levelDpi: number;
  /** 1-based index of the parent column, or null for the table. */
  parentColumn: number | null;
  /** Rotation centre in this column's own stage coordinates (inches, y up). */
  center: [number, number];
  x?: SceneChannel;
  y?: SceneChannel;
  rot?: SceneChannel;
}

export interface SceneSpec {
  frameCount: number;
  fps: number;
  cameraRes: [number, number];
  /** Camera pixels per stage inch (camera size = res / dpi). */
  cameraDpi: number;
  resQuality: number;
  columns: SceneColumn[];
}

function num(value: number): string {
  if (!Number.isFinite(value)) throw new Error(`OPENTOONZ_SCENE_NON_FINITE: ${value}`);
  const fixed = value.toFixed(6).replace(/\.?0+$/, '');
  return fixed === '-0' ? '0' : fixed;
}

function quotePath(path: string): string {
  return `"${path.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
}

function assertLevelName(name: string): string {
  if (!/^[a-z][a-z0-9_]{0,47}$/.test(name)) throw new Error(`OPENTOONZ_SCENE_BAD_LEVEL_NAME: ${name}`);
  return name;
}

function channelXml(tag: string, channel: SceneChannel | undefined, pad: string): string[] {
  if (!channel) return [];
  const keys = [...(channel.keys ?? [])].sort((a, b) => a.frame - b.frame);
  if (!keys.length && channel.default === 0) return [];
  const out = [`${pad}<${tag}>`, `${pad}  <default>`, `${pad}    ${num(channel.default)}`, `${pad}  </default>`];
  if (keys.length) {
    out.push(`${pad}  <keyframes>`);
    keys.forEach((key, i) => {
      const segOut = i < keys.length - 1 ? keys[i + 1].frame - key.frame : (i > 0 ? key.frame - keys[i - 1].frame : 1);
      const segIn = i > 0 ? key.frame - keys[i - 1].frame : segOut;
      out.push(`${pad}    <E>`);
      if (i > 0) out.push(`${pad}      <prev>`, `${pad}        ${num(key.value)} ${num(segIn * 0.35)}`, `${pad}      </prev>`);
      out.push(`${pad}      ${num(key.frame)} ${num(key.value)} ${num(segOut * 0.35)}`, `${pad}    </E>`);
    });
    out.push(`${pad}  </keyframes>`);
  }
  out.push(`${pad}</${tag}>`);
  return out;
}

/** The project file (<projectFolder>/otproject_otprj.xml): standard folders relative to the project. */
export function buildOpenToonzProjectFile(): string {
  const folders = ['inputs', 'drawings', 'scenes', 'extras', 'outputs', 'palettes'];
  return [
    '<project>',
    '  <version>', '    70 1', '  </version>',
    '  <folders>',
    ...folders.map((f) => `    <folder name="${f}" path="${f}"/>`),
    '  </folders>',
    '</project>',
    '',
  ].join('\n');
}

/** scenes.xml in the scenes folder — points the scene back at its project (one folder up). */
export function buildScenesXml(): string {
  return ['<parentProject type="projectFolder">', '  ".."', '</parentProject>', ''].join('\n');
}

/** The .tnz scene: camera + PNG output settings, one level per column, pegbar rig, fx DAG. */
export function buildOpenToonzScene(spec: SceneSpec): string {
  if (!Number.isInteger(spec.frameCount) || spec.frameCount <= 0) throw new Error('OPENTOONZ_SCENE_BAD_FRAME_COUNT');
  if (!spec.columns.length) throw new Error('OPENTOONZ_SCENE_NO_COLUMNS');
  const [camW, camH] = spec.cameraRes;
  let nextId = 1;
  const levelIds = spec.columns.map(() => nextId++);
  const columnIds = spec.columns.map(() => nextId++);
  const fxIds = spec.columns.map(() => nextId++);
  const xsheetFxId = nextId++;
  const outputFxId = nextId++;

  const lines: string[] = [];
  lines.push(`<tnz framecount="${spec.frameCount}" version="${OPENTOONZ_SCENE_VERSION}">`);
  lines.push('  <generator>', '    "Solomon OpenToonz engine"', '  </generator>');
  lines.push('  <properties>');
  lines.push('    <cameras>', '      <camera>');
  lines.push('        <cameraSize>', `          ${num(camW / spec.cameraDpi)} ${num(camH / spec.cameraDpi)}`, '        </cameraSize>');
  lines.push('        <cameraRes>', `          ${camW} ${camH}`, '        </cameraRes>');
  lines.push('        <cameraXPrevalence>', '          1', '        </cameraXPrevalence>');
  lines.push('        <interestRect>', '          0 0 -1 -1', '        </interestRect>');
  lines.push('      </camera>', '    </cameras>');
  lines.push('    <outputs>', '      <output name="main">');
  lines.push('        <range>', '          0 -1', '        </range>');
  lines.push('        <step>', '          1', '        </step>');
  lines.push('        <shrink>', '          1', '        </shrink>');
  lines.push('        <fps>', `          ${num(spec.fps)}`, '        </fps>');
  lines.push('        <path>', '          "+outputs/.png"', '        </path>');
  lines.push('        <bpp>', '          32', '        </bpp>');
  lines.push('        <resquality>', `          ${spec.resQuality}`, '        </resquality>');
  lines.push('        <formatsProperties>', '          <formatProperties ext="png">',
    '            <property name="Alpha Channel" type="bool" value="true"/>',
    '          </formatProperties>', '        </formatsProperties>');
  lines.push('      </output>', '    </outputs>');
  lines.push('  </properties>');

  lines.push('  <levelSet>', '    <levels>');
  spec.columns.forEach((col, i) => {
    lines.push(`      <level id='${levelIds[i]}'>`,
      `        ${assertLevelName(col.levelName)}`,
      `        <info dpix="${num(col.levelDpi)}" dpiy="${num(col.levelDpi)}"/>`,
      '        <path>', `          ${quotePath(col.levelPath)}`, '        </path>',
      '      </level>');
  });
  lines.push('    </levels>', '  </levelSet>');

  lines.push('  <xsheet>', '    <columns>');
  spec.columns.forEach((_col, i) => {
    lines.push(`      <levelColumn id='${columnIds[i]}'>`,
      '        <status>', '          0', '        </status>',
      '        <cells>', '          <cell>', `            0 ${spec.frameCount} <level id='${levelIds[i]}'/> 1 0`, '          </cell>', '        </cells>',
      '        <fx>', `          <Toonz_columnFx id='${fxIds[i]}'>`, '          </Toonz_columnFx>', '        </fx>',
      '      </levelColumn>');
  });
  lines.push('    </columns>');

  lines.push('    <pegbars>');
  lines.push('      <pegbar id="Table">', '        <parent id="None" handle="B" parentHandle="B"></parent>', '      </pegbar>');
  lines.push('      <pegbar id="Camera1" activeboth="yes">', '        <parent id="Table" handle="B" parentHandle="B"></parent>', '      </pegbar>');
  spec.columns.forEach((col, i) => {
    if (col.parentColumn !== null && (col.parentColumn < 1 || col.parentColumn > spec.columns.length || col.parentColumn === i + 1)) {
      throw new Error(`OPENTOONZ_SCENE_BAD_PARENT: column ${i + 1} → ${col.parentColumn}`);
    }
    const parentId = col.parentColumn === null ? 'Table' : `Col${col.parentColumn}`;
    lines.push(`      <pegbar id="Col${i + 1}">`,
      `        <parent id="${parentId}" handle="B" parentHandle="B"></parent>`,
      '        <center>', `          ${num(col.center[0])} ${num(col.center[1])} 0 0`, '        </center>',
      ...channelXml('x', col.x, '        '),
      ...channelXml('y', col.y, '        '),
      ...channelXml('rot', col.rot, '        '),
      '      </pegbar>');
  });
  lines.push('    </pegbars>');

  lines.push('    <fxnodes>', '      <terminal>');
  fxIds.forEach((id) => lines.push('        <fxnode>', `          <Toonz_columnFx id='${id}'/>`, '        </fxnode>'));
  lines.push('      </terminal>');
  lines.push('      <xsheet>', `        <Toonz_xsheetFx id='${xsheetFxId}'>`, '        </Toonz_xsheetFx>', '      </xsheet>');
  lines.push('      <output>', `        <Toonz_outputFx id='${outputFxId}'>`, '          <ports>', '            <source>',
    `              <Toonz_xsheetFx id='${xsheetFxId}'/>`, '            </source>', '          </ports>', '        </Toonz_outputFx>', '      </output>');
  lines.push('    </fxnodes>');
  lines.push('  </xsheet>', '</tnz>', '');
  return lines.join('\n');
}
