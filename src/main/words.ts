// Short spoken words that Swoop acts on itself, without asking the model.

const bare = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{M}\p{N}\s']/gu, '').replace(/\s+/g, ' ').trim();

// "top" and "stopped" are what a clipped "stop" sounds like.
export const saysStop = (s: string) => /^(please )?(stop|stopp|stopped|top|cancel|cancel that|halt|quit it|never ?mind|abort|stop it|stop stop|ruko|bas|रुको|बस)( it| that| now| please)?$/.test(bare(s));
export const saysYes = (s: string) => /^(yes|yeah|yep|yup|sure|ok|okay|allow|allow it|go ahead|do it|confirm|send it|yes please|yes do it|haan|ha|हाँ|हां)( please| go ahead)?$/.test(bare(s));
export const saysNo = (s: string) => /^(no|nope|nah|don't|dont|do not|don't do it|don't allow|deny|no thanks|no don't|nahi|नहीं)$/.test(bare(s)) || saysStop(s);
export const saysGoOn = (s: string) => /^(continue|go on|carry on|resume|keep going|go ahead|proceed)( please)?$/.test(bare(s));
