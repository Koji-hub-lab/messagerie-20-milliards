'use strict';
// Fourni avec le projet de droits : le lien entre votre messagerie et le moteur Maelys Datalog.
// Ce module ne connaît ni les sockets ni vos groupes. On lui donne un vocabulaire et un
// texte de règles ; il répond ensuite à des demandes, à partir des faits qu'on lui fournit.
const crypto = require('node:crypto');
const { Engine, Predicate, ExplanationKind } = require('@maelys-dev/datalog/wasm');

const KINDS = {
  edb: Predicate.edb,                  // fait fourni par le programme à chaque décision
  'policy-fact': Predicate.policyFact, // fait écrit dans le texte de la politique
  idb: Predicate.idb,                  // relation déduite, à usage interne des règles
  query: Predicate.idbQuery,           // relation déduite que le programme peut interroger
};

class Policy {
  // domain : { name, predicates: [[nom, arité, sorte], …], atoms: [symboles cités par les règles] }
  // source : le texte Datalog. id : un nom de version, par exemple 'chat.v1'.
  static async load(domain, source, id = 'chat.v1') {
    const engine = await Engine.create({ profile: 'small' });
    try {
      engine.registerDomain(domain.name,
        domain.predicates.map(([name, arity, kind]) => {
          if (!KINDS[kind]) throw new Error(`sorte de prédicat inconnue : ${kind}`);
          return KINDS[kind](name, arity);
        }), domain.atoms);
      return new Policy(engine, engine.loadInlineRuleset(domain.name, id, source), source, id);
    } catch (error) { engine.close(); throw error; }
  }

  constructor(engine, ruleset, source, id) {
    this.engine = engine;
    this.id = id;
    this.source = source;
    this.fingerprint = ruleset.fingerprint; // calculée par le moteur sur le texte chargé
    this.sha256 = crypto.createHash('sha256').update(source).digest('hex');
    this.input = ruleset.edb();
    this.session = ruleset.prepare({ explanations: ExplanationKind.TRUE | ExplanationKind.FALSE });
  }

  // request : { user, action, group, dest } ; group et dest valent '-' quand ils sont absents.
  // facts   : [{ predicate: 'member', terms: ['atelier', 'alice'] }, …]
  // Rend { allowed, recipients, obstacles } :
  //   allowed    — la politique déduit-elle allow(user, action, group, dest) ?
  //   recipients — les D pour lesquels elle déduit deliver(D), si la demande est permise ;
  //   obstacles  — sinon, ce qui a manqué à chaque règle essayée (voir readObstacles).
  decide(request, facts) {
    const { user, action, group = '-', dest = '-' } = request;
    const terms = [user, action, group, dest];
    this.input.reset();
    this.input.addFacts([{ predicate: 'request', terms }, ...facts]);
    const result = this.session.solve(this.input);
    try {
      const allowed = result.containsFact('allow', terms);
      return {
        allowed,
        recipients: allowed ? result.enumeratePredicateFacts('deliver', 1).map(([name]) => name) : [],
        obstacles: allowed ? [] : readObstacles(result.explainFalse('allow', terms)),
      };
    } finally { result.close(); }
  }

  close() { this.engine.close(); }
}

// Lit le document « pourquoi faux » du moteur. Chaque obstacle rendu a la forme :
//   { rule, depth, kind, predicate, terms, comparison }
//   rule      — le numéro de la règle essayée, dans l'ordre du texte, à partir de 1
//               (les faits écrits dans la politique ne sont pas comptés) ;
//   depth     — 0 pour une règle de allow ; 1 et plus quand le moteur est descendu dans
//               une relation intermédiaire pour dire pourquoi elle n'a rien donné ;
//   kind      — 'positive-no-match' : une condition attendue n'a trouvé aucun fait ;
//               'negative-contradicted' : un fait présent contredit un not(…) ;
//               'comparison-false' : une comparaison comme N < M est fausse ;
//   predicate, terms — la condition en cause, par exemple 'muted' et ['atelier', 'bob'] ;
//   comparison — { left, op, right } pour une comparaison, sinon null.
function readObstacles(document) {
  const obstacles = [];
  let rule = null; let depth = 0;
  for (const line of document.split('\n')) {
    const diagnostic = /^diagnostic=\d+ rule=(\d+) depth=(\d+)/.exec(line);
    if (diagnostic) { rule = Number(diagnostic[1]); depth = Number(diagnostic[2]); continue; }
    const kind = /^obstacle=([a-z-]+)/.exec(line);
    if (!kind) continue;
    const pattern = /pattern="([a-z_]+)"\(([^)]*)\)/.exec(line);
    const comparison = /lhs=(\S+) op=(\S+) rhs=(\S+)/.exec(line);
    obstacles.push({
      rule, depth, kind: kind[1],
      predicate: pattern ? pattern[1] : null,
      terms: pattern ? pattern[2].split(',').map((term) => term.replace(/^"|"$/g, '')) : [],
      comparison: comparison ? { left: comparison[1], op: comparison[2], right: comparison[3] } : null,
    });
  }
  return obstacles;
}

module.exports = { Policy, readObstacles };
