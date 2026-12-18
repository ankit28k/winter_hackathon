import type { BedCategory, VulnerabilityFlags } from './types.js';
import { EMPTY_FLAGS } from './types.js';

export interface ParsedIntake {
  category: BedCategory;
  groupSize: number;
  approxAge?: number;
  flags: VulnerabilityFlags;
  landmark: string;
  /** Which phrases triggered which fields — shown in the UI so the dispatcher can verify. */
  evidence: string[];
  parser: 'rules' | 'bedrock';
  /** Set when Bedrock is configured but the call failed, so the fallback is never silent (e.g. "AccessDeniedException"). */
  fallbackReason?: string;
  /** Fields where Bedrock and the rules parser read the report differently, so the dispatcher can check them. */
  disagreements?: { field: string; rules: string; bedrock: string }[];
  /** Model or inference profile that produced the result (Bedrock only), for transparency in the UI. */
  modelId?: string;
}

const has = (text: string, words: string[]) => words.find((w) => new RegExp(`(^|[^a-z])${w}`, 'i').test(text));

/**
 * Deterministic English + Hinglish field-report parser. It is the fallback when Bedrock is not
 * configured or fails, and the reference the Bedrock output is validated against.
 */
export function parseFieldReportRules(raw: string): ParsedIntake {
  const text = ` ${raw.toLowerCase().replace(/\s+/g, ' ')} `;
  const evidence: string[] = [];
  const flags: VulnerabilityFlags = { ...EMPTY_FLAGS };

  const mark = (field: keyof VulnerabilityFlags, words: string[]) => {
    const hit = has(text, words);
    if (hit) {
      flags[field] = true;
      evidence.push(`${field} ← "${hit}"`);
    }
  };

  mark('elderly', ['old', 'elderly', 'aged', 'budh', 'buzurg', 'boodh', 'dada', 'dadi', 'nana', 'nani', 'senior', 'बुजुर्ग', 'बुज़ुर्ग', 'बूढ़', 'बुढ़', 'दादा', 'दादी']);
  mark('child', ['child', 'children', 'kid', 'baby', 'infant', 'bachch', 'bachcha', 'bacche', 'baccha', 'toddler', 'girl child', 'बच्च', 'शिशु', 'नवजात']);
  mark('medical', ['cough', 'fever', 'injur', 'wound', 'bleed', 'sick', 'ill ', 'breath', 'unconscious', 'shiver', 'bimar', 'bukhar', 'khansi', 'chot', 'tb ', 'asthma', 'बीमार', 'बुखार', 'खांसी', 'खाँसी', 'चोट', 'खून', 'सांस', 'साँस', 'बेहोश', 'कांप', 'काँप']);
  mark('wetClothing', ['wet', 'soaked', 'damp', 'bheeg', 'geela', 'gila', 'भीग', 'गीला', 'गीले']);
  mark('noBlanket', ['no blanket', 'without blanket', 'kambal nahi', 'bina kambal', 'no cover', 'thin shawl', 'barefoot', 'no jacket', 'no warm', 'कंबल नहीं', 'कम्बल नहीं', 'बिना कंबल', 'बिना कम्बल', 'नंगे पैर']);
  mark('intoxicated', ['drunk', 'intoxicat', 'nasha', 'nashe', 'smack', 'solution', 'alcohol', 'sharab', 'नशे', 'नशा', 'शराब']);
  mark('pregnant', ['pregnant', 'garbhvati', 'expecting', 'गर्भवती', 'प्रेग्नेंट']);
  mark('wheelchair', ['wheelchair', 'cannot walk', "can't walk", 'chal nahi', 'disabled', 'viklang', 'amputee', 'crutch', 'व्हीलचेयर', 'चल नहीं', 'विकलांग', 'बैसाखी']);

  // Age: "70 years", "approx 65", "age 8", "65 saal".
  let approxAge: number | undefined;
  const ageMatch = text.match(/(?:age[d]?\s*|approx\.?\s*|around\s*|~)?(\d{1,3})\s*(?:years?|yrs?|yo|saal|sal|y\/o|साल)/i)
    ?? text.match(/age[d]?\s*(\d{1,3})/i);
  if (ageMatch) {
    const n = Number(ageMatch[1]);
    if (n > 0 && n < 110) {
      approxAge = n;
      evidence.push(`age ${n} ← "${ageMatch[0].trim()}"`);
      if (n >= 60 && !flags.elderly) {
        flags.elderly = true;
        evidence.push('elderly ← age ≥ 60');
      }
      if (n < 12 && !flags.child) {
        flags.child = true;
        evidence.push('child ← age < 12');
      }
    }
  }

  // Group size: "family of 4", "4 people", "with 2 kids".
  let groupSize = 1;
  const fam = text.match(/family of (\d{1,2})|(\d{1,2})\s*(?:people|persons|log|members|logon|लोग)/i);
  if (fam) groupSize = Number(fam[1] ?? fam[2]);
  const kids = text.match(/(?:with|and|aur|और)\s*(\d{1,2})\s*(?:kids?|child\w*|bac+h\w*|bach\w*|बच्च\S*)/i);
  if (kids) groupSize = Math.max(groupSize, 1 + Number(kids[1]));
  if (groupSize > 1) evidence.push(`group of ${groupSize}`);

  // Category.
  let category: BedCategory = 'men';
  const female = has(text, ['woman', 'women', 'lady', 'female', 'mahila', 'aurat', 'she ', 'her ', 'girl', 'dadi', 'nani', 'mother', 'maa ', 'महिला', 'औरत', 'लड़की', 'माँ', 'दादी']);
  if (flags.child || groupSize > 1 || has(text, ['family', 'parivar', 'couple', 'परिवार'])) {
    category = 'family';
    evidence.push('category family ← child/group/family mention');
  } else if (female || flags.pregnant) {
    category = 'women';
    evidence.push(`category women ← "${female ?? 'pregnant'}"`);
  }

  // Landmark: text after near/opposite/under/at/paas.
  // English prepositions come before the place ("near X"); Hindi postpositions after it ("X ke paas").
  const lm = raw.match(/\b(?:near|opposite|opp\.?|under|below|outside|behind|at)\s+([^,.;\n]{3,60})/i);
  const hi =
    raw.match(/((?:[^\s,;.]+\s+){0,3}[^\s,;.]+)\s+(?:ke\s+paas|ke\s+neeche|ke\s+bahar|ke\s+saamne)\b/i) ??
    raw.match(/((?:[^\s,;.।]+\s+){0,3}[^\s,;.।]+)\s+(?:के\s+पास|के\s+नीचे|के\s+बाहर|के\s+सामने)/);
  const PERSON_WORDS = /^(ek|do|teen|buzurg|budha|boodha|aadmi|admi|aurat|mahila|ladka|ladki|bacche|bachche|bachcha|baccha|aur|man|woman|old|family|एक|दो|बुजुर्ग|बुज़ुर्ग|बूढ़ा|आदमी|औरत|महिला|लड़का|लड़की|बच्चे|और|\d+|साल|saal|years?)$/i;
  let hindiPlace = '';
  if (hi) {
    const words = hi[1]!.split(/\s+/);
    while (words.length && PERSON_WORDS.test(words[0]!)) words.shift();
    hindiPlace = words.join(' ');
  }
  const landmark = (lm ? lm[1]! : hindiPlace).trim();
  if (landmark) evidence.push(`landmark ← "${landmark}"`);

  return { category, groupSize: Math.min(groupSize, 12), approxAge, flags, landmark, evidence, parser: 'rules' };
}
