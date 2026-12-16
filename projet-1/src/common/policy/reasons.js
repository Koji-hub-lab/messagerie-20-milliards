'use strict';

const MSG = {
  muted:                 'Vous êtes en sourdine dans ce groupe.',
  'send-restricted':     'L\'envoi est réservé aux administrateurs de ce groupe.',
  'invite-restricted':   'Les invitations sont réservées aux administrateurs de ce groupe.',
  'rank-required':       'Il faut un rang supérieur à celui de la cible.',
  'owner-required':      'Seul le propriétaire peut faire cela.',
  'admin-required':      'Il faut être administrateur ou propriétaire.',
  'target-not-eligible': 'La cible ne peut pas faire l\'objet de cette action.',
  'already-muted':       'Cette personne est déjà en sourdine.',
  'not-muted':           'Cette personne n\'est pas en sourdine.',
  'already-banned':      'Cette personne est déjà bannie.',
  'not-banned':          'Cette personne n\'est pas bannie.',
  'already-member':      'Cette personne est déjà membre.',
  'already-invited':     'Cette personne est déjà invitée.',
  'invitation-required': 'Une invitation est nécessaire pour entrer.',
  full:                  'Le groupe est complet.',
};

// Un obstacle -> un code de motif (ou null si on ne peut / ne doit pas l'expliquer).
function codeFor(request, o) {
  const { user, action, dest } = request;
  const key = `${o.kind}:${o.predicate}`;
  const who = o.terms[1];                       // 2e terme : l'utilisateur visé par le fait
  switch (key) {
    case 'negative-contradicted:muted':
      if (action === 'gbroadcast' && who === user) return 'muted';
      if (action === 'mute' && who === dest) return 'already-muted';
      return null;
    case 'negative-contradicted:banned':
      return action === 'ban' && who === dest ? 'already-banned' : null;
    case 'negative-contradicted:member':
      if (action === 'invite' && who === dest) return 'already-member';
      return null;
    case 'negative-contradicted:invited':
      return action === 'invite' && who === dest ? 'already-invited' : null;
    case 'positive-no-match:muted':
      return action === 'unmute' ? 'not-muted' : null;
    case 'positive-no-match:banned':
      return action === 'unban' ? 'not-banned' : null;
    case 'positive-no-match:setting':
      if (action === 'gbroadcast' && o.terms[1] === 'send') return 'send-restricted';
      if (action === 'invite' && o.terms[1] === 'invite') return 'invite-restricted';
      return null;
    case 'positive-no-match:invited':
      return action === 'join' ? 'invitation-required' : null;
    case 'positive-no-match:has_room':
      return action === 'join' ? 'full' : null;
    case 'positive-no-match:group_admin':
      // seul chemin possible pour ces actions (sinon : faux motif pour gbroadcast/invite)
      return ['unmute', 'unban', 'set'].includes(action) ? 'admin-required' : null;
    case 'positive-no-match:outranks':
    case 'comparison-false:':
      return ['kick', 'mute'].includes(action) ? 'rank-required' : null;
    case 'positive-no-match:role':
      if (['promote', 'demote', 'ban'].includes(action)) {
        return o.terms[1] === user ? 'owner-required' : 'target-not-eligible';
      }
      return null;
    default:
      if (o.kind === 'comparison-false') return ['kick', 'mute'].includes(action) ? 'rank-required' : null;
      return null;
  }
}

// request : { user, action, group, dest } ; obstacles : verdict.obstacles ;
// visibleFacts : les faits que ce demandeur a le droit de connaître.
function reasonsFor(request, obstacles, visibleFacts) {
  const isMember = visibleFacts.some(f => f.predicate === 'member' && f.terms[1] === request.user);
  // Un extérieur n'apprend rien sur le groupe, sauf pour une demande d'entrée.
  const outsiderOk = new Set(['invitation-required', 'full']);

  const found = new Map();
  for (const o of obstacles) {
    if (o.predicate === 'blocked') continue;           // garde-fou : jamais de blocage
    const code = codeFor(request, o);
    if (!code) continue;
    if (!isMember && !(request.action === 'join' && outsiderOk.has(code))) continue;
    found.set(code, MSG[code]);                         // Map : un motif répété n'apparaît qu'une fois
  }
  return [...found].map(([code, message]) => ({ code, message }));
}

module.exports = { reasonsFor };