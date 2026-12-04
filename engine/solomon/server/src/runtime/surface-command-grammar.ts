// THE CONSOLE'S SURFACE-COMMAND GRAMMAR, on the server. app/src/dashboard/surfaceCommands.ts classifySurfaceCommand
// is the ONE classifier for on-device commands ("explain why", "read source 2", "details", "handle my comms", "send the
// acks" …). A server with no window answers some of them itself (headless-surface-commands.ts, comms-autopilot-voice.ts),
// and the same words must work, so the classifier is copied here whole. Pure: no imports, no I/O.

// ── The client's grammar, copied whole (app/src/dashboard/surfaceCommands.ts classifySurfaceCommand) ──────────────
// Copied rather than imported: the server compiles server/src only. Keep it byte-for-byte in step with the client;
// tests/headless-voice-commands checks the two agree.
const DETAIL_NOUN = '(?:details?|research|rest|findings|breakdown|full (?:answer|report|story|research|response)|whole (?:answer|report|story|thing)|long version|sources you used)';
const DETAILS_PATTERNS: RegExp[] = [
  new RegExp(`^(?:let me hear|let'?s hear|i want to hear|i want|i'?d like|i would like)(?: (?:the|all the|all of the|more|some))? ${DETAIL_NOUN}$`),
  new RegExp(`^(?:give|tell|show|read|send|get) me(?: (?:the|more|all the|all of the|some|your|its))? ${DETAIL_NOUN}(?: please)?$`),
  new RegExp(`^show(?: me)?(?: (?:the|your))? ${DETAIL_NOUN}$`),
  /^(?:the )?details?(?: please)?$/,
  /^tell me more(?: about (?:that|this|it))?(?: please)?$/,
  /^more (?:detail|details|info|information)(?: please)?$/,
  /^(?:expand|elaborate|go deeper|dig deeper|drill down|unpack)(?: on (?:that|this|it)| (?:that|this|it))?(?: please)?$/,
  /^walk me through (?:it|that|this)$/,
  /^what did you find(?: out)?$/,
];

/** The client's classifier, verbatim. Returns the client's command string, or null. */
export function classifyClientSurfaceCommand(raw: string): string | null {
  const c = raw.toLowerCase().trim().replace(/[.!?]+$/, '')
    .replace(/^(?:(?:hey |ok |okay )?solomon,? )?(?:please |can you |could you |would you )?/, '');
  if (/^(show( me)?|open( up)?|bring up|pull up|display|take me to|go to)( the| my)?( evidence| operator)? ?(dashboard|board|console)$/.test(c)) return 'open';
  if (/^(show( me)?|open( up)?|bring up|pull up|display|take me to|go to)( the| my)? evidence$/.test(c)) return 'open';
  if (/^(close|hide|dismiss)( the| my)?( evidence| operator)? ?(dashboard|board|console)$/.test(c)) return 'close';
  if (/^(solomon,? )?wake up$/.test(c)) return 'wake';
  if (/^(show( me)?|open)?( the| my)? ?crm( wall)?$/.test(c)) return 'crm';
  if (/^(show( me)?|open)?( the| my)? ?(operation|ops|merchant) wall$/.test(c)) return 'crm';
  if (/^(solomon,? )?(handle|take over|watch|cover) (my )?(incoming )?(comms|communications|messages|texts)( for me)?( while i.{0,30})?$/.test(c)) return 'autopilot-on';
  if (/^(solomon,? )?(stop|quit) (handling|watching|covering) (my )?(incoming )?(comms|communications|messages|texts)$/.test(c)) return 'autopilot-off';
  if (/^(turn |switch |put )?(the )?(comms )?autopilot (on|back on)$|^(turn|switch) on (the )?(comms )?autopilot$|^(arm|engage|enable|start) (the )?(comms )?autopilot$/.test(c)) return 'autopilot-on';
  if (/^(turn |switch )?(the )?(comms )?autopilot off$|^(turn|switch) off (the )?(comms )?autopilot$|^(disarm|disengage|disable|stop) (the )?(comms )?autopilot$/.test(c)) return 'autopilot-off';
  if (/^(solomon,? )?(send|release|fire off) (the )?(queued )?acks?( now)?$/.test(c)) return 'release-acks';
  if (/^(solomon,? )?(report|status report|debrief|what( '|')?s? happened|catch me up|check ?in|good morning)$/.test(c)) return 'report:good morning';
  const reportContinue = /^(solomon,? )?report (next|yes|no|skip)$/.exec(c);
  if (reportContinue) return `report:${reportContinue[2]}`;
  if (/^(stop|be quiet|quiet|hush|shut up|silence|enough|that'?s enough|never ?mind)( talking| reading| please)?$/.test(c)) return 'hush';
  if (DETAILS_PATTERNS.some((pattern) => pattern.test(c))) return 'details';
  if (/^(explain( why| yourself| that| it)?|why|show (me )?(the |your )?reasoning|why did you (say|pick|choose|conclude|keep) (that|this|those|these|them)|why (those|these) sources|why did you throw (them|those|that) out)$/.test(c)) return 'explain';
  const readByNumber = /^read( me)?( back)?( the)? ?(source|box|page) ?(number )?(\d{1,2})$/.exec(c);
  if (readByNumber) return `read:${readByNumber[6]}`;
  const readByName = /^read( me)?( the)? ([a-z0-9.-]{3,40}) (source|page|article)$/.exec(c);
  if (readByName) return `read:${readByName[3]}`;
  const engineQuestion = /\b(why|how|when|where|who|which)\b/.test(c)
    || (/\bwhat\b/.test(c) && !/\b(doing|working|status)\b/.test(c));
  if (!engineQuestion && c.length <= 60 && /\b(codegen|code gen)('s)?\b/.test(c) && /(show|open|see|view|watch|task|work|doing|status)/.test(c)) return 'codegen-view';
  if (!engineQuestion && c.length <= 60 && /\btitan('s)?\b/.test(c) && /(show|open|see|view|watch|task|work|doing|status|render)/.test(c)) return 'render-view';
  if (c.length <= 44 && !/\b(what|why|how|when|where|who|which|\?)\b/.test(c)
    && /\b(dashboard|board|console|evidence)\b/.test(c)
    && !/\bboard\s+(?:meeting|minutes|members?|of\s+directors)\b/.test(c)) {
    if (/^(close|hide|dismiss)/.test(c)) return 'close';
    if (/^(show|open|bring|pull|display|take|go|view|see|s?e?show)/.test(c)) return 'open';
  }
  return null;
}
