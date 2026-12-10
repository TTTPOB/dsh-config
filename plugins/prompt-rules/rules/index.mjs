// List new rule files here; this order controls additions within a slot.
import goal from './goal.mjs';
import ptc from './ptc.mjs';
import runtime from './runtime.mjs';
import team from './team.mjs';
import provider from './provider.mjs';

export default [...goal, ...ptc, ...runtime, ...team, ...provider];
