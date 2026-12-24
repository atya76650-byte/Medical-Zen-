// server.ts
import http from "http";
import fs4 from "node:fs";
import path4 from "path";
import express2 from "express";
import dotenv from "dotenv";

// server/medicineIndex.ts
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import readline from "node:readline";

// src/domain/medicineMatcher.ts
var DOSAGE_FORM_TOKENS = /* @__PURE__ */ new Set([
  "tablet",
  "tablets",
  "tab",
  "tabs",
  "capsule",
  "capsules",
  "cap",
  "caps",
  "syrup",
  "syr",
  "suspension",
  "susp",
  "elixir",
  "linctus",
  "liquid",
  "oral",
  "injection",
  "inj",
  "vial",
  "ampoule",
  "infusion",
  "cream",
  "gel",
  "ointment",
  "oint",
  "lotion",
  "topical",
  "drops",
  "drop",
  "eye",
  "ear",
  "nasal",
  "strip",
  "bottle",
  "pack",
  "packet",
  "tube",
  "sachet",
  "powder",
  "solution",
  "spray",
  "inhaler",
  "rotacaps",
  "respules",
  "dt",
  "md"
]);
var RELEASE_MODIFIERS = /* @__PURE__ */ new Set([
  "sr",
  "cr",
  "er",
  "xr",
  "mr",
  "pr",
  "dr",
  "dsr",
  "od",
  "bd",
  "hs",
  "xl",
  "ls",
  "ds",
  "dx",
  "af",
  "mf",
  "cv",
  "lb",
  "plus",
  "forte",
  "duo",
  "trio",
  "extra",
  "junior",
  "jr",
  "stat",
  "pulse",
  "kid",
  "kidtab",
  "iv",
  "im"
]);
var UNIT_TOKENS = /* @__PURE__ */ new Set(["mg", "mcg", "ug", "g", "gm", "ml", "l", "iu", "w", "v", "of", "per", "in"]);
var ALLOWED_DOSAGE_FORMS = /* @__PURE__ */ new Set([
  "tablet",
  "capsule",
  "syrup",
  "injection",
  "cream",
  "drops",
  "other"
]);
function normalizeText(text) {
  return (text || "").toLowerCase().replace(/[^a-z0-9.%+/-\s]/g, " ").replace(/[-/]+/g, " ").replace(/\s+/g, " ").trim();
}
function inferDosageForm(text) {
  const lower = (text || "").toLowerCase();
  if (!lower.trim()) return null;
  if (/\b(rotacap|rotacaps|capsule|capsules|cap|caps|softgel)\b/.test(lower)) return "capsule";
  if (/\b(syrup|syr|suspension|susp|elixir|linctus|oral liquid|dry syrup|liquid)\b/.test(lower)) return "syrup";
  if (/\b(injection|inj|vial|ampoule|infusion)\b/.test(lower)) return "injection";
  if (/\b(cream|gel|ointment|oint|lotion|topical|paste)\b/.test(lower)) return "cream";
  if (/\b(drops|drop|eye drop|ear drop|nasal drop|respules)\b/.test(lower)) return "drops";
  if (/\b(tablet|tablets|tab|tabs|kidtab)\b/.test(lower)) return "tablet";
  if (/\b(powder|sachet|inhaler|spray|solution|granules)\b/.test(lower)) return "other";
  return null;
}
function parsePackUnits(packSize) {
  const text = (packSize || "").toLowerCase();
  const match = text.match(/(\d+)\s*(tablets?|tabs?|capsules?|caps?|sachets?|units?|pcs?|ampoules?|vials?|bottles?)/i);
  if (match) {
    const parsed = parseInt(match[1], 10);
    if (Number.isFinite(parsed) && parsed >= 1 && parsed <= 1e3) return parsed;
  }
  const bareMatch = text.match(/\b(\d+)\s*['"]?[ts]\b/i);
  if (bareMatch) {
    const parsed = parseInt(bareMatch[1], 10);
    if (Number.isFinite(parsed) && parsed >= 1 && parsed <= 1e3) return parsed;
  }
  return 1;
}
function extractStrengthInfo(text) {
  const lower = (text || "").toLowerCase();
  const strengthTokens = [];
  const numericSet = /* @__PURE__ */ new Set();
  const unitRegex = /\b(\d+(?:\.\d+)?)\s*(mg|mcg|ug|gm|g|ml|iu|%)\b/gi;
  let match;
  while ((match = unitRegex.exec(lower)) !== null) {
    const num = String(parseFloat(match[1]));
    const unit = match[2].toLowerCase();
    const token = `${num}${unit}`;
    if (!strengthTokens.includes(token)) strengthTokens.push(token);
    if (unit !== "ml" || !/\b5ml\b/.test(lower)) {
      numericSet.add(num);
    }
  }
  const withoutPackNumbers = lower.replace(/\b(?:strip|bottle|packet|box|tube|vial)\s+of\s+\d+(?:\.\d+)?\s*(?:ml|gm|g|tablets?|capsules?|drops?|sachets?)?\b/g, " ").replace(/\b([1-3]?[0-9])\s*(?:tablets?|tabs?|capsules?|caps?|sachets?|strips?|units?)\b/g, " ");
  const standaloneRegex = /\b(\d+(?:\.\d+)?)\b/g;
  while ((match = standaloneRegex.exec(withoutPackNumbers)) !== null) {
    const val = parseFloat(match[1]);
    if (Number.isFinite(val) && val > 0 && val <= 5e3) {
      const normalizedNum = String(val);
      numericSet.add(normalizedNum);
      if (!strengthTokens.some((t) => t.startsWith(normalizedNum))) {
        strengthTokens.push(normalizedNum);
      }
    }
  }
  return {
    strengthTokens,
    numericStrengths: Array.from(numericSet)
  };
}
function parseMedicineText(rawInput, extraStrength, extraDosageForm, extraGenericSalt, extraPackSize) {
  const raw = (rawInput || "").trim();
  const normalized = normalizeText(raw);
  const brandClean = normalized.replace(/\b\d+(?:\.\d+)?\s*(?:mg|mcg|ug|gm|g|ml|iu|%)\b/g, " ").replace(/\b\d+(?:\.\d+)?\b/g, " ").replace(/[%+.]/g, " ").replace(/\s+/g, " ").trim();
  const rawWords = brandClean.split(" ").map((w) => w.trim()).filter((w) => w.length >= 1 && !DOSAGE_FORM_TOKENS.has(w) && !UNIT_TOKENS.has(w));
  const brandWords = rawWords.filter((w) => /[a-z]/.test(w));
  const brandRoot = brandWords[0] || "";
  const brandPhrase = brandWords.join(" ");
  const combinedStrengthText = [raw, extraStrength || ""].filter(Boolean).join(" ");
  const { strengthTokens, numericStrengths } = extractStrengthInfo(combinedStrengthText);
  const explicitForm = extraDosageForm && ALLOWED_DOSAGE_FORMS.has(extraDosageForm) ? extraDosageForm : null;
  const inferredForm = inferDosageForm(`${raw} ${extraPackSize || ""} ${extraDosageForm || ""}`);
  const dosageForm = inferredForm || explicitForm;
  const genericNorm = normalizeText(extraGenericSalt || "").replace(/\b\d+(?:\.\d+)?\s*(?:mg|mcg|ug|gm|g|ml|iu|%)\b/g, " ").replace(/\b\d+(?:\.\d+)?\b/g, " ").replace(/[%+.]/g, " ").trim();
  const genericWords = genericNorm.split(" ").filter((w) => w.length >= 3 && !DOSAGE_FORM_TOKENS.has(w) && !UNIT_TOKENS.has(w));
  return {
    raw,
    normalized,
    brandRoot,
    brandWords,
    brandPhrase,
    strengthTokens,
    numericStrengths,
    dosageForm,
    packUnits: parsePackUnits(extraPackSize),
    genericWords
  };
}
function levenshteinDistance(a, b) {
  if (a === b) return 0;
  if (!a.length) return b.length;
  if (!b.length) return a.length;
  const prev = new Array(b.length + 1);
  const curr = new Array(b.length + 1);
  for (let j = 0; j <= b.length; j++) prev[j] = j;
  for (let i = 1; i <= a.length; i++) {
    curr[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      curr[j] = Math.min(prev[j] + 1, curr[j - 1] + 1, prev[j - 1] + cost);
    }
    for (let j = 0; j <= b.length; j++) prev[j] = curr[j];
  }
  return prev[b.length];
}
function isAllowedTypo(a, b) {
  if (!a || !b) return false;
  if (a === b) return true;
  if (Math.min(a.length, b.length) < 4) return false;
  const dist = levenshteinDistance(a, b);
  const maxLen = Math.max(a.length, b.length);
  if (maxLen <= 5) return dist <= 1;
  return dist <= 2;
}
function getCandidateName(c) {
  return (c.name || c.brandName || "").trim();
}
function getCandidateGeneric(c) {
  return (c.genericName || c.genericSalt || "").trim();
}
function getCandidateBarcodes(c) {
  const out = /* @__PURE__ */ new Set();
  if (c.barcode) out.add(c.barcode.trim());
  for (const b of c.barcodes || []) {
    if (b && b.trim()) out.add(b.trim());
  }
  for (const b of c.linkedBarcodes || []) {
    if (b && b.trim()) out.add(b.trim());
  }
  return Array.from(out);
}
function compareStrengths(queryStrengths, candStrengths) {
  if (queryStrengths.length === 0 && candStrengths.length === 0) {
    return { delta: 0, cap: 1, exact: false, mismatch: false, warning: null, reason: null };
  }
  if (queryStrengths.length === 0 && candStrengths.length > 0) {
    return {
      delta: 0.02,
      cap: 0.89,
      exact: false,
      mismatch: false,
      warning: "Strength not specified in query",
      reason: null
    };
  }
  if (queryStrengths.length > 0 && candStrengths.length === 0) {
    return {
      delta: -0.06,
      cap: 0.85,
      exact: false,
      mismatch: false,
      warning: "Catalogue entry missing strength",
      reason: null
    };
  }
  const qSorted = [...queryStrengths].sort();
  const cSorted = [...candStrengths].sort();
  if (qSorted.length === cSorted.length && qSorted.every((v, idx) => v === cSorted[idx])) {
    return { delta: 0.3, cap: 1, exact: true, mismatch: false, warning: null, reason: "Strength match" };
  }
  if (queryStrengths.length === 1 && candStrengths.length >= 2) {
    const qVal = parseFloat(queryStrengths[0]);
    const otherCand = candStrengths.filter((s) => s !== queryStrengths[0]);
    const candSumAll = candStrengths.reduce((acc, s) => acc + parseFloat(s), 0);
    const candSumOther = otherCand.reduce((acc, s) => acc + parseFloat(s), 0);
    if (Math.abs(candSumAll - qVal) < 0.01 || candStrengths.includes(queryStrengths[0]) && (otherCand.length === 0 || Math.abs(candSumOther - qVal) < 0.01)) {
      return { delta: 0.3, cap: 1, exact: true, mismatch: false, warning: null, reason: "Combined strength match" };
    }
  }
  if (candStrengths.length === 1 && queryStrengths.length >= 2) {
    const cVal = parseFloat(candStrengths[0]);
    const otherQuery = queryStrengths.filter((s) => s !== candStrengths[0]);
    const qSumAll = queryStrengths.reduce((acc, s) => acc + parseFloat(s), 0);
    const qSumOther = otherQuery.reduce((acc, s) => acc + parseFloat(s), 0);
    if (Math.abs(qSumAll - cVal) < 0.01 || queryStrengths.includes(candStrengths[0]) && (otherQuery.length === 0 || Math.abs(qSumOther - cVal) < 0.01)) {
      return { delta: 0.3, cap: 1, exact: true, mismatch: false, warning: null, reason: "Combined strength match" };
    }
  }
  const overlaps = queryStrengths.filter((q) => candStrengths.includes(q));
  if (overlaps.length > 0) {
    return {
      delta: 0.05,
      cap: 0.78,
      exact: false,
      mismatch: true,
      warning: `Combination strength differs (${queryStrengths.join("/")} vs ${candStrengths.join("/")})`,
      reason: "Partial strength overlap"
    };
  }
  return {
    delta: -0.25,
    cap: 0.62,
    exact: false,
    mismatch: true,
    warning: `Strength mismatch (${queryStrengths.join("/")} vs ${candStrengths.join("/")})`,
    reason: null
  };
}
function scoreMedicineCandidate(queryRaw, candidate, options) {
  const warnings = [];
  const reasons = [];
  const candName = getCandidateName(candidate);
  const candGeneric = getCandidateGeneric(candidate);
  if (!queryRaw.trim() || !candName) {
    return {
      record: candidate,
      score: 0,
      confidence: "none",
      brandStem: "",
      warnings: ["Empty medicine query or candidate"],
      reasons: []
    };
  }
  const queryDigits = queryRaw.replace(/[\s-]/g, "");
  const candBarcodes = getCandidateBarcodes(candidate);
  if (/^\d{6,14}$/.test(queryDigits) && candBarcodes.some((b) => b === queryDigits || b.endsWith(queryDigits))) {
    const parsedCand = parseMedicineText(candName, candidate.strength, candidate.dosageForm, candGeneric, candidate.packSize);
    return {
      record: candidate,
      score: 1,
      confidence: "exact",
      brandStem: parsedCand.brandPhrase || parsedCand.brandRoot,
      warnings: candidate.isDiscontinued ? ["Catalogue product marked discontinued"] : [],
      reasons: ["Exact barcode match"]
    };
  }
  const q = parseMedicineText(queryRaw, options?.expectedStrength, options?.expectedDosageForm);
  const c = parseMedicineText(candName, candidate.strength, candidate.dosageForm, candGeneric, candidate.packSize);
  let score = 0;
  let scoreCap = 1;
  let brandMismatch = false;
  let brandExact = false;
  if (q.brandRoot && c.brandRoot) {
    if (q.brandPhrase === c.brandPhrase) {
      score += 0.6;
      brandExact = true;
      reasons.push("Exact brand stem match");
    } else if (q.brandRoot === c.brandRoot) {
      const extraQuery = q.brandWords.slice(1).filter((w) => !c.brandWords.slice(1).includes(w));
      const extraCand = c.brandWords.slice(1).filter((w) => !q.brandWords.slice(1).includes(w));
      if (extraQuery.length === 0 && extraCand.length === 0) {
        score += 0.58;
        brandExact = true;
        reasons.push("Exact brand stem match");
      } else if (extraQuery.length === 0 && extraCand.every((w) => RELEASE_MODIFIERS.has(w))) {
        const startsWithBrandWords = q.brandWords.every((w, idx) => c.brandWords[idx] === w);
        if (q.brandWords.length >= 2 && startsWithBrandWords) {
          score += 0.54;
          scoreCap = Math.min(scoreCap, 0.9);
        } else {
          score += 0.48;
          scoreCap = Math.min(scoreCap, 0.87);
        }
        warnings.push(`Variant modifier on match (${c.brandWords.join(" ")})`);
        reasons.push("Brand stem match with formulation modifier");
      } else {
        score += 0.4;
        scoreCap = Math.min(scoreCap, 0.78);
        warnings.push(`Brand qualifiers differ (${q.brandPhrase} vs ${c.brandPhrase})`);
      }
    } else if (isAllowedTypo(q.brandRoot, c.brandRoot)) {
      score += 0.46;
      scoreCap = Math.min(scoreCap, 0.88);
      warnings.push(`Approximate brand spelling (${q.brandRoot} -> ${c.brandRoot})`);
      reasons.push("Typo-tolerant brand stem match");
    } else {
      const significantQWords = q.brandWords.filter((w) => w.length >= 3);
      const matchedSaltWords = significantQWords.filter(
        (qw) => c.genericWords.some((gw) => gw === qw || isAllowedTypo(qw, gw))
      );
      if (significantQWords.length > 0 && matchedSaltWords.length === significantQWords.length) {
        score += 0.5;
        scoreCap = Math.min(scoreCap, 0.87);
        reasons.push("Generic salt match");
      } else if (significantQWords.length > 0 && matchedSaltWords.length > 0) {
        score += 0.32;
        scoreCap = Math.min(scoreCap, 0.72);
        warnings.push("Partial generic salt match");
      } else {
        const candMfgNorm = normalizeText(candidate.manufacturer || "");
        const matchedMfgWords = significantQWords.filter(
          (qw) => candMfgNorm && candMfgNorm.includes(qw)
        );
        if (significantQWords.length > 0 && matchedMfgWords.length === significantQWords.length) {
          score += 0.52;
          scoreCap = Math.min(scoreCap, 0.84);
          reasons.push("Manufacturer match");
        } else if (significantQWords.length > 0 && matchedMfgWords.length > 0) {
          score += 0.34;
          scoreCap = Math.min(scoreCap, 0.74);
          reasons.push("Partial manufacturer match");
        } else {
          brandMismatch = true;
          const isPrefixTrap = c.brandRoot.startsWith(q.brandRoot) || q.brandRoot.startsWith(c.brandRoot);
          score += isPrefixTrap ? 0.18 : 0.08;
          scoreCap = Math.min(scoreCap, 0.45);
          warnings.push(`Brand root mismatch (${q.brandRoot} vs ${c.brandRoot})`);
        }
      }
    }
  } else if (c.genericWords.length > 0 && q.normalized) {
    const matched = q.brandWords.filter((w) => c.genericWords.includes(w));
    if (matched.length > 0) {
      score += 0.4;
      scoreCap = Math.min(scoreCap, 0.8);
      reasons.push("Generic salt match");
    } else if (q.dosageForm && c.dosageForm && q.dosageForm === c.dosageForm) {
      score += 0.55;
      scoreCap = Math.min(scoreCap, 0.78);
      reasons.push("Dosage form match");
    }
  } else if (q.dosageForm && c.dosageForm && q.dosageForm === c.dosageForm) {
    score += 0.55;
    scoreCap = Math.min(scoreCap, 0.78);
    reasons.push("Dosage form match");
  }
  const strengthCmp = compareStrengths(q.numericStrengths, c.numericStrengths);
  score += strengthCmp.delta;
  scoreCap = Math.min(scoreCap, strengthCmp.cap);
  if (strengthCmp.warning) warnings.push(strengthCmp.warning);
  if (strengthCmp.reason) reasons.push(strengthCmp.reason);
  if (q.dosageForm && c.dosageForm) {
    if (q.dosageForm === c.dosageForm) {
      score += 0.09;
      reasons.push("Dosage form match");
    } else {
      score -= 0.22;
      scoreCap = Math.min(scoreCap, 0.62);
      warnings.push(`Dosage form mismatch (expected ${q.dosageForm}, got ${c.dosageForm})`);
    }
  } else if (!q.dosageForm && c.dosageForm === "tablet") {
    score += 0.01;
  }
  if (options?.expectedManufacturer && candidate.manufacturer) {
    const qMfg = normalizeText(options.expectedManufacturer);
    const cMfg = normalizeText(candidate.manufacturer);
    if (qMfg && cMfg && (cMfg.includes(qMfg) || qMfg.includes(cMfg))) {
      score += 0.03;
      reasons.push("Manufacturer match");
    }
  }
  if (candidate.verified) {
    score += 0.01;
  }
  if (candidate.isDiscontinued) {
    score -= 0.08;
    scoreCap = Math.min(scoreCap, 0.85);
    warnings.push("Marked discontinued in reference dataset");
  }
  const finalScore = Math.max(0, Math.min(scoreCap, Number(score.toFixed(4))));
  let confidence = "none";
  if (brandMismatch || finalScore < 0.4) {
    confidence = "none";
  } else if (finalScore >= 0.94 && brandExact && !strengthCmp.mismatch && warnings.length === 0) {
    confidence = "exact";
  } else if (finalScore >= 0.8 && !strengthCmp.mismatch && !warnings.some((w) => w.includes("Dosage form mismatch"))) {
    confidence = "high";
  } else {
    confidence = "low";
  }
  return {
    record: candidate,
    score: finalScore,
    confidence,
    brandStem: c.brandPhrase || c.brandRoot,
    warnings,
    reasons
  };
}
function getDistinctIdentityKey(cand) {
  const parsed = parseMedicineText(
    getCandidateName(cand),
    cand.strength,
    cand.dosageForm,
    getCandidateGeneric(cand),
    cand.packSize
  );
  return `${parsed.brandPhrase}|${parsed.numericStrengths.join(",")}|${parsed.dosageForm || "other"}`;
}
function rankMedicineCandidates(queryRaw, records, options) {
  const limit = options?.limit ?? 20;
  const minScore = options?.minScore ?? 0.5;
  const scored = [];
  for (const rec of records) {
    const item = scoreMedicineCandidate(queryRaw, rec, options);
    if (item.score >= minScore && item.confidence !== "none") {
      scored.push(item);
    }
  }
  scored.sort((a, b) => {
    if (Math.abs(b.score - a.score) > 5e-3) return b.score - a.score;
    const discA = a.record.isDiscontinued ? 1 : 0;
    const discB = b.record.isDiscontinued ? 1 : 0;
    if (discA !== discB) return discA - discB;
    const verA = a.record.verified ? 1 : 0;
    const verB = b.record.verified ? 1 : 0;
    if (verA !== verB) return verB - verA;
    return getCandidateName(a.record).localeCompare(getCandidateName(b.record));
  });
  const limited = scored.slice(0, limit);
  if (limited.length === 0) {
    return {
      candidates: [],
      bestMatch: null,
      confidence: "none",
      requiresConfirmation: true,
      warnings: ["No reliable medicine match found \u2014 confirm manually before saving"]
    };
  }
  const top = limited[0];
  const topIdentity = getDistinctIdentityKey(top.record);
  const closeRival = limited.slice(1).find((c) => getDistinctIdentityKey(c.record) !== topIdentity && top.score - c.score <= 0.06);
  let overallConfidence = top.confidence;
  const warnings = [...top.warnings];
  let requiresConfirmation = top.confidence !== "exact" && top.confidence !== "high";
  if (closeRival) {
    overallConfidence = "ambiguous";
    requiresConfirmation = true;
    warnings.push(
      `Multiple medicines closely match (${getCandidateName(top.record)} vs ${getCandidateName(closeRival.record)})`
    );
  }
  if (top.confidence === "low") {
    requiresConfirmation = true;
  }
  return {
    candidates: limited,
    bestMatch: top,
    confidence: overallConfidence,
    requiresConfirmation,
    warnings: Array.from(new Set(warnings))
  };
}
function isReasonableIsoDate(dateStr, maxFutureYears = 12) {
  if (!dateStr || !/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) return false;
  const [y, m, d] = dateStr.split("-").map((n) => parseInt(n, 10));
  if (m < 1 || m > 12 || d < 1 || d > 31) return false;
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) return false;
  const nowYear = (/* @__PURE__ */ new Date()).getUTCFullYear();
  return y >= 1995 && y <= nowYear + maxFutureYears;
}
function validateOcrExtraction(raw) {
  const warnings = [];
  const rawBrand = typeof raw.brandName === "string" ? raw.brandName.trim().slice(0, 160) : "";
  const rawSalt = typeof raw.genericSalt === "string" ? raw.genericSalt.trim().slice(0, 240) : "";
  const rawStrength = typeof raw.strength === "string" ? raw.strength.trim().slice(0, 80) : "";
  const rawForm = typeof raw.dosageForm === "string" ? raw.dosageForm.trim().toLowerCase() : "";
  const rawManufacturer = typeof raw.manufacturer === "string" ? raw.manufacturer.trim().slice(0, 160) : "";
  const rawBatch = typeof raw.batchNumber === "string" && raw.batchNumber.trim() ? raw.batchNumber.trim().slice(0, 64) : null;
  const rawMfgDate = typeof raw.mfgDate === "string" && raw.mfgDate.trim() ? raw.mfgDate.trim().slice(0, 32) : null;
  const rawExpDate = typeof raw.expiryDate === "string" && raw.expiryDate.trim() ? raw.expiryDate.trim().slice(0, 32) : null;
  let confidence = typeof raw.confidence === "number" && Number.isFinite(raw.confidence) ? Math.max(0, Math.min(1, raw.confidence)) : 0.5;
  const brandClean = /^\d{6,}$/.test(rawBrand.replace(/[\s-]/g, "")) ? "" : rawBrand;
  if (!brandClean) {
    warnings.push("Medicine brand name missing or unreadable in OCR output");
    confidence = Math.min(confidence, 0.35);
  }
  let dosageForm = ALLOWED_DOSAGE_FORMS.has(rawForm) ? rawForm : inferDosageForm(brandClean) || "other";
  const inferredFromBrand = inferDosageForm(brandClean);
  if (rawForm && !ALLOWED_DOSAGE_FORMS.has(rawForm)) {
    const normalizedForm = inferDosageForm(rawForm);
    if (normalizedForm) {
      dosageForm = normalizedForm;
    } else {
      warnings.push(`Unrecognized OCR dosage form "${rawForm}" \u2014 verify manually`);
      confidence = Math.min(confidence, 0.65);
    }
  } else if (inferredFromBrand && dosageForm !== inferredFromBrand) {
    warnings.push(`OCR dosage form "${dosageForm}" contradicts brand label (${inferredFromBrand})`);
    dosageForm = inferredFromBrand;
    confidence = Math.min(confidence, 0.65);
  }
  if (!rawStrength) {
    warnings.push("Strength not detected \u2014 verify mg/ml strength before saving");
    confidence = Math.min(confidence, 0.72);
  }
  let mfgDate = rawMfgDate;
  let expiryDate = rawExpDate;
  if (mfgDate && expiryDate && /^\d{4}-\d{2}-\d{2}$/.test(mfgDate) && /^\d{4}-\d{2}-\d{2}$/.test(expiryDate) && mfgDate > expiryDate) {
    warnings.push(`Manufacturing date (${mfgDate}) is after expiry date (${expiryDate})`);
    confidence = Math.min(confidence, 0.45);
  }
  if (mfgDate && !isReasonableIsoDate(mfgDate, 1)) {
    warnings.push(`Unrecognized or future manufacturing date "${mfgDate}" \u2014 cleared for manual check`);
    mfgDate = null;
    confidence = Math.min(confidence, 0.7);
  }
  if (expiryDate && !isReasonableIsoDate(expiryDate, 15)) {
    warnings.push(`Suspicious or invalid expiry date "${expiryDate}" \u2014 verify strip print`);
    expiryDate = null;
    confidence = Math.min(confidence, 0.55);
  }
  let mrp = typeof raw.mrp === "number" && Number.isFinite(raw.mrp) ? raw.mrp : null;
  if (mrp === null && typeof raw.mrpText === "string" && raw.mrpText.trim()) {
    const numMatch = raw.mrpText.match(/-?\d+(?:\.\d+)?/);
    if (numMatch) {
      const parsedMrp = parseFloat(numMatch[0]);
      if (Number.isFinite(parsedMrp)) mrp = parsedMrp;
    }
  }
  if (mrp !== null && (mrp <= 0 || mrp > 5e5)) {
    warnings.push(`Out-of-range OCR MRP (${mrp}) \u2014 cleared for manual entry`);
    mrp = null;
    confidence = Math.min(confidence, 0.7);
  }
  return {
    brandName: brandClean,
    genericSalt: rawSalt,
    strength: rawStrength,
    dosageForm,
    manufacturer: rawManufacturer,
    batchNumber: rawBatch,
    mfgDate,
    expiryDate,
    mrp,
    confidence: Number(confidence.toFixed(2)),
    requiresConfirmation: true,
    warnings,
    verified: false
  };
}

// server/medicineIndex.ts
function inferIndexedDosageForm(name, packSize) {
  return inferDosageForm(`${name} ${packSize}`) || "other";
}
function parseCompositionAndStrength(comp1, comp2) {
  const parts = [comp1, comp2].map((s) => s.trim()).filter(Boolean);
  const genericSalt = parts.join(" + ");
  const strengths = [];
  for (const part of parts) {
    const matches = part.match(/\(([^)]+)\)/g);
    if (matches) {
      for (const m of matches) {
        strengths.push(m.slice(1, -1).trim());
      }
    }
  }
  const strength = strengths.join(" / ");
  return { genericSalt, strength };
}
function parseCsvLineFast(line) {
  const out = [];
  let cur = "";
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (inQuotes) {
      if (ch === '"') {
        if (i + 1 < line.length && line[i + 1] === '"') {
          cur += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        cur += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ",") {
      out.push(cur);
      cur = "";
    } else {
      cur += ch;
    }
  }
  out.push(cur);
  return out;
}
var MedicineReferenceIndex = class {
  constructor() {
    this.records = [];
    this.exactMap = /* @__PURE__ */ new Map();
    this.stemBuckets = /* @__PURE__ */ new Map();
    this.prefixBuckets = /* @__PURE__ */ new Map();
    this.saltBuckets = /* @__PURE__ */ new Map();
    this.manufacturerBuckets = /* @__PURE__ */ new Map();
    this.formBuckets = /* @__PURE__ */ new Map();
    this.ready = false;
    this.loadingPromise = null;
    this.activeCount = 0;
  }
  isReady() {
    return this.ready;
  }
  getStats() {
    return {
      totalCount: this.records.length,
      activeCount: this.activeCount,
      ready: this.ready
    };
  }
  addToBucket(map, key, idx, maxBucketSize) {
    if (!key) return;
    let list = map.get(key);
    if (!list) {
      list = [idx];
      map.set(key, list);
    } else if (!maxBucketSize || list.length < maxBucketSize) {
      list.push(idx);
    }
  }
  addRecord(recInput) {
    const parsed = parseMedicineText(
      recInput.brandName,
      recInput.strength,
      recInput.dosageForm,
      recInput.genericSalt,
      recInput.packSize
    );
    const rec = {
      ...recInput,
      composition: recInput.composition || recInput.genericSalt || "",
      brandStem: recInput.brandStem || parsed.brandPhrase || parsed.brandRoot,
      unitsPerPack: recInput.unitsPerPack || parsed.packUnits || parsePackUnits(recInput.packSize)
    };
    const idx = this.records.length;
    this.records.push(rec);
    if (!rec.isDiscontinued) this.activeCount++;
    const norm = parsed.normalized;
    if (norm && !this.exactMap.has(norm)) {
      this.exactMap.set(norm, idx);
    }
    if (parsed.brandRoot) {
      this.addToBucket(this.stemBuckets, parsed.brandRoot, idx);
      if (parsed.brandRoot.length >= 3) {
        this.addToBucket(this.prefixBuckets, parsed.brandRoot.slice(0, 3), idx);
      }
      if (parsed.brandRoot.length >= 2) {
        this.addToBucket(this.prefixBuckets, parsed.brandRoot.slice(0, 2), idx, 5e3);
      }
    }
    if (parsed.brandPhrase && parsed.brandPhrase !== parsed.brandRoot) {
      this.addToBucket(this.stemBuckets, parsed.brandPhrase, idx);
    }
    for (const gw of parsed.genericWords.slice(0, 6)) {
      if (gw.length >= 3) {
        this.addToBucket(this.saltBuckets, gw, idx, 5e3);
      }
    }
    const mfgWords = normalizeText(rec.manufacturer).split(" ").filter((w) => w.length >= 3 && !["ltd", "limited", "pvt", "private", "inc", "corp", "india", "pharma", "pharmaceuticals", "labs", "laboratories"].includes(w));
    for (const mw of mfgWords.slice(0, 3)) {
      this.addToBucket(this.manufacturerBuckets, mw, idx, 3e3);
    }
    this.addToBucket(this.formBuckets, rec.dosageForm, idx, 600);
  }
  async loadFromGzipCsv(filePath) {
    if (this.loadingPromise) return this.loadingPromise;
    this.loadingPromise = (async () => {
      if (!fs.existsSync(filePath)) {
        this.ready = true;
        return;
      }
      const stream = fs.createReadStream(filePath).pipe(zlib.createGunzip());
      const rl = readline.createInterface({ input: stream, crlfDelay: Infinity });
      let isHeader = true;
      for await (const line of rl) {
        if (!line) continue;
        if (isHeader) {
          isHeader = false;
          continue;
        }
        const cols = parseCsvLineFast(line);
        if (cols.length < 7) continue;
        const id = cols[0]?.trim() || String(this.records.length + 1);
        const brandName = cols[1]?.trim() || "";
        if (!brandName) continue;
        const mrpRaw = parseFloat(cols[2]?.trim() || "0");
        const mrp = Number.isFinite(mrpRaw) && mrpRaw >= 0 ? mrpRaw : 0;
        const isDiscontinued = String(cols[3] || "").trim().toUpperCase() === "TRUE";
        const manufacturer = cols[4]?.trim() || "";
        const type = cols[5]?.trim() || "Allopathy";
        const packSize = cols[6]?.trim() || "";
        const comp1 = cols[7]?.trim() || "";
        const comp2 = cols[8]?.trim() || "";
        const { genericSalt, strength } = parseCompositionAndStrength(comp1, comp2);
        const dosageForm = inferIndexedDosageForm(brandName, packSize);
        this.addRecord({
          id,
          brandName,
          brandNameLower: brandName.toLowerCase(),
          genericSalt,
          composition: genericSalt,
          strength,
          dosageForm,
          manufacturer,
          packSize,
          mrp,
          category: type.charAt(0).toUpperCase() + type.slice(1),
          isDiscontinued
        });
      }
      this.ready = true;
    })();
    return this.loadingPromise;
  }
  collectCandidateRecords(queryText) {
    const parsedQuery = parseMedicineText(queryText);
    const candidateIndices = /* @__PURE__ */ new Set();
    const exactIdx = this.exactMap.get(parsedQuery.normalized);
    if (exactIdx !== void 0) {
      candidateIndices.add(exactIdx);
    }
    if (parsedQuery.brandPhrase) {
      const phraseHits = this.stemBuckets.get(parsedQuery.brandPhrase);
      if (phraseHits) {
        for (const idx of phraseHits) candidateIndices.add(idx);
      }
    }
    if (parsedQuery.brandRoot) {
      const rootHits = this.stemBuckets.get(parsedQuery.brandRoot);
      if (rootHits) {
        for (const idx of rootHits) candidateIndices.add(idx);
      }
      if (parsedQuery.brandRoot.length >= 3) {
        const p3 = this.prefixBuckets.get(parsedQuery.brandRoot.slice(0, 3));
        if (p3) {
          for (let i = 0; i < p3.length && candidateIndices.size < 4500; i++) {
            candidateIndices.add(p3[i]);
          }
        }
      }
      if (parsedQuery.brandRoot.length >= 2 && candidateIndices.size < 250) {
        const p2 = this.prefixBuckets.get(parsedQuery.brandRoot.slice(0, 2));
        if (p2) {
          for (let i = 0; i < p2.length && candidateIndices.size < 3500; i++) {
            candidateIndices.add(p2[i]);
          }
        }
      }
    }
    for (const word of parsedQuery.brandWords.slice(0, 3)) {
      if (word.length < 3) continue;
      const saltHits = this.saltBuckets.get(word);
      if (saltHits) {
        for (let i = 0; i < saltHits.length && candidateIndices.size < 6e3; i++) {
          candidateIndices.add(saltHits[i]);
        }
      }
    }
    if (candidateIndices.size < 800) {
      for (const word of parsedQuery.brandWords.slice(0, 2)) {
        if (word.length < 3) continue;
        const mfgHits = this.manufacturerBuckets.get(word);
        if (mfgHits) {
          for (let i = 0; i < mfgHits.length && candidateIndices.size < 3e3; i++) {
            candidateIndices.add(mfgHits[i]);
          }
        }
      }
    }
    if (candidateIndices.size === 0 && parsedQuery.dosageForm) {
      const formHits = this.formBuckets.get(parsedQuery.dosageForm);
      if (formHits) {
        for (let i = 0; i < formHits.length && candidateIndices.size < 500; i++) {
          candidateIndices.add(formHits[i]);
        }
      }
    }
    if (candidateIndices.size === 0 && parsedQuery.brandWords.length > 0) {
      const needle = parsedQuery.brandWords[0];
      for (let i = 0; i < this.records.length && candidateIndices.size < 500; i++) {
        const rec = this.records[i];
        if (rec.brandNameLower.includes(needle) || rec.genericSalt.toLowerCase().includes(needle) || rec.manufacturer.toLowerCase().includes(needle) || rec.dosageForm.includes(needle)) {
          candidateIndices.add(i);
        }
      }
    }
    return Array.from(candidateIndices, (idx) => this.records[idx]);
  }
  searchRanked(queryText, options) {
    const clean = queryText.trim();
    if (clean.length < 2) {
      return {
        candidates: [],
        bestMatch: null,
        confidence: "none",
        requiresConfirmation: true,
        warnings: ["Query too short"]
      };
    }
    const pool = this.collectCandidateRecords(clean);
    return rankMedicineCandidates(clean, pool, {
      limit: options?.limit ?? 25,
      minScore: options?.minScore ?? 0.52,
      expectedStrength: options?.expectedStrength,
      expectedDosageForm: options?.expectedDosageForm,
      expectedManufacturer: options?.expectedManufacturer
    });
  }
  search(queryText, maxResults = 25) {
    return this.searchRanked(queryText, { limit: maxResults, minScore: 0.52 }).candidates.map(
      (c) => c.record
    );
  }
  matchBrand(extractedBrand, options) {
    const brandText = typeof extractedBrand === "string" ? extractedBrand : extractedBrand?.brandName || "";
    const clean = brandText.trim();
    if (!clean) return null;
    const mergedOptions = typeof extractedBrand === "object" && extractedBrand !== null ? {
      expectedStrength: options?.expectedStrength ?? extractedBrand.strength ?? null,
      expectedDosageForm: options?.expectedDosageForm ?? extractedBrand.dosageForm ?? null,
      expectedManufacturer: options?.expectedManufacturer ?? extractedBrand.manufacturer ?? null,
      limit: options?.limit
    } : options || {};
    const ranked = this.searchRanked(clean, {
      limit: mergedOptions?.limit ?? 8,
      minScore: 0.55,
      expectedStrength: mergedOptions?.expectedStrength,
      expectedDosageForm: mergedOptions?.expectedDosageForm,
      expectedManufacturer: mergedOptions?.expectedManufacturer
    });
    if (!ranked.bestMatch || ranked.confidence === "none") {
      return null;
    }
    return {
      record: ranked.bestMatch.record,
      score: ranked.bestMatch.score,
      confidence: ranked.confidence,
      requiresConfirmation: ranked.requiresConfirmation,
      warnings: ranked.warnings,
      candidates: ranked.candidates
    };
  }
};
var medicineReferenceIndex = new MedicineReferenceIndex();
function getDefaultDatasetPath() {
  return path.resolve(process.cwd(), "server-data", "indian_medicines_250k.csv.gz");
}

// server/app.ts
import fs3 from "node:fs";
import path3 from "node:path";
import express from "express";
import { GoogleGenAI as GoogleGenAI2 } from "@google/genai";

// server/aiControls.ts
import fs2 from "node:fs";
import path2 from "node:path";
import { z } from "zod";
var DEFAULT_AI_POLICY = {
  photoOcrEnabled: true,
  catalogueAssistEnabled: true,
  voiceTranscribeEnabled: true,
  insightsSummaryEnabled: true,
  maxCallsPerMinute: 12,
  maxDailyCalls: 120,
  dailyBudgetInr: 75
};
var AiControlPatchSchema = z.object({
  photoOcrEnabled: z.boolean().optional(),
  catalogueAssistEnabled: z.boolean().optional(),
  voiceTranscribeEnabled: z.boolean().optional(),
  insightsSummaryEnabled: z.boolean().optional(),
  maxCallsPerMinute: z.number().int().min(1).max(60).optional(),
  maxDailyCalls: z.number().int().min(1).max(2e3).optional(),
  dailyBudgetInr: z.number().min(1).max(1e4).optional()
});
var USD_TO_INR_ESTIMATE = 85;
var INPUT_USD_PER_1M = 0.15;
var OUTPUT_USD_PER_1M = 0.6;
function getKolkataDateKey(now = /* @__PURE__ */ new Date()) {
  const istMs = now.getTime() + 5.5 * 3600 * 1e3;
  return new Date(istMs).toISOString().slice(0, 10);
}
function estimateTokensFromChars(chars) {
  if (!Number.isFinite(chars) || chars <= 0) return 0;
  return Math.max(1, Math.ceil(chars / 4));
}
function estimateCostUsdFromTokens(inputTokens, outputTokens) {
  const usd = Math.max(0, inputTokens) / 1e6 * INPUT_USD_PER_1M + Math.max(0, outputTokens) / 1e6 * OUTPUT_USD_PER_1M;
  return Number(usd.toFixed(6));
}
function createEmptyCounters(dateIst) {
  return {
    dateIst,
    totalCalls: 0,
    byFeature: {
      photo_ocr: 0,
      catalogue_assist: 0,
      voice_transcribe: 0,
      insights_summary: 0,
      barcode_search: 0
    },
    estimatedInputTokens: 0,
    estimatedOutputTokens: 0,
    estimatedCostUsd: 0,
    estimatedCostInr: 0,
    blockedCalls: 0,
    lastErrorCode: null,
    lastCallAt: null
  };
}
function isFeatureEnabled(policy, feature) {
  switch (feature) {
    case "photo_ocr":
      return policy.photoOcrEnabled;
    case "catalogue_assist":
      return policy.catalogueAssistEnabled;
    case "voice_transcribe":
      return policy.voiceTranscribeEnabled;
    case "insights_summary":
      return policy.insightsSummaryEnabled;
    case "barcode_search":
      return policy.catalogueAssistEnabled;
  }
}
var AiControlsManager = class {
  constructor(storePath = path2.resolve(process.cwd(), "server-data", "ai-controls.json"), options) {
    this.stateByPharmacy = /* @__PURE__ */ new Map();
    this.minuteWindowByPharmacy = /* @__PURE__ */ new Map();
    this.globalMinuteWindow = [];
    this.globalDailyDateIst = getKolkataDateKey();
    this.globalDailyCalls = 0;
    this.tokenSeq = 0;
    this.storePath = storePath;
    this.maxGlobalPerMinute = Math.max(1, options?.maxGlobalPerMinute ?? 120);
    this.maxGlobalDailyCalls = Math.max(1, options?.maxGlobalDailyCalls ?? 2e3);
    this.loadFromDisk();
  }
  normalizePharmacyId(pharmacyId) {
    const clean = (pharmacyId || "").trim();
    if (!/^[a-zA-Z0-9_-]{1,128}$/.test(clean)) {
      throw new Error("INVALID_PHARMACY_ID");
    }
    return clean;
  }
  loadFromDisk() {
    if (!this.storePath) return;
    try {
      if (!fs2.existsSync(this.storePath)) return;
      const raw = fs2.readFileSync(this.storePath, "utf8");
      const parsed = JSON.parse(raw);
      if (!parsed || typeof parsed !== "object") return;
      for (const [key, val] of Object.entries(parsed)) {
        if (val?.policy && val?.usage) {
          this.stateByPharmacy.set(key, {
            policy: { ...DEFAULT_AI_POLICY, ...val.policy },
            usage: {
              ...createEmptyCounters(val.usage.dateIst || getKolkataDateKey()),
              ...val.usage,
              byFeature: {
                photo_ocr: val.usage.byFeature?.photo_ocr || 0,
                catalogue_assist: val.usage.byFeature?.catalogue_assist || 0,
                voice_transcribe: val.usage.byFeature?.voice_transcribe || 0,
                insights_summary: val.usage.byFeature?.insights_summary || 0,
                barcode_search: val.usage.byFeature?.barcode_search || 0
              }
            }
          });
        }
      }
    } catch {
    }
  }
  persistToDisk() {
    if (!this.storePath) return;
    try {
      const dir = path2.dirname(this.storePath);
      if (!fs2.existsSync(dir)) {
        fs2.mkdirSync(dir, { recursive: true });
      }
      const serializable = {};
      for (const [k, v] of this.stateByPharmacy.entries()) {
        serializable[k] = v;
      }
      const tempPath = `${this.storePath}.tmp`;
      fs2.writeFileSync(tempPath, JSON.stringify(serializable, null, 2), "utf8");
      fs2.renameSync(tempPath, this.storePath);
    } catch {
    }
  }
  getOrCreateState(pharmacyId, now = /* @__PURE__ */ new Date()) {
    const key = this.normalizePharmacyId(pharmacyId);
    const todayIst = getKolkataDateKey(now);
    let existing = this.stateByPharmacy.get(key);
    if (!existing) {
      existing = {
        policy: { ...DEFAULT_AI_POLICY },
        usage: createEmptyCounters(todayIst)
      };
      this.stateByPharmacy.set(key, existing);
    } else if (existing.usage.dateIst !== todayIst) {
      existing.usage = createEmptyCounters(todayIst);
      this.persistToDisk();
    }
    return existing;
  }
  pruneMinuteWindow(key, nowMs) {
    const arr = this.minuteWindowByPharmacy.get(key) || [];
    const active = arr.filter((entry) => nowMs - entry.ts < 6e4);
    this.minuteWindowByPharmacy.set(key, active);
    return active;
  }
  pruneGlobalWindow(nowMs, todayIst) {
    if (this.globalDailyDateIst !== todayIst) {
      this.globalDailyDateIst = todayIst;
      this.globalDailyCalls = 0;
    }
    const cutoff = nowMs - 6e4;
    while (this.globalMinuteWindow.length > 0 && this.globalMinuteWindow[0] <= cutoff) {
      this.globalMinuteWindow.shift();
    }
  }
  getUsageSummary(pharmacyId, now = /* @__PURE__ */ new Date(), apiKeyConfigured = Boolean(process.env.GEMINI_API_KEY)) {
    const key = this.normalizePharmacyId(pharmacyId);
    const state = this.getOrCreateState(key, now);
    const recent = this.pruneMinuteWindow(key, now.getTime());
    return {
      pharmacyId: key,
      dateIst: state.usage.dateIst,
      policy: { ...state.policy },
      usage: {
        ...state.usage,
        byFeature: { ...state.usage.byFeature }
      },
      remainingDailyCalls: Math.max(0, state.policy.maxDailyCalls - state.usage.totalCalls),
      remainingDailyBudgetInr: Math.max(
        0,
        Number((state.policy.dailyBudgetInr - state.usage.estimatedCostInr).toFixed(4))
      ),
      callsInCurrentMinute: recent.length,
      apiKeyConfigured
    };
  }
  updateControls(pharmacyId, patch, now = /* @__PURE__ */ new Date()) {
    const validated = AiControlPatchSchema.parse(patch);
    const state = this.getOrCreateState(pharmacyId, now);
    state.policy = {
      ...state.policy,
      ...validated
    };
    this.persistToDisk();
    return this.getUsageSummary(pharmacyId, now);
  }
  checkAndConsume(params) {
    const now = params.now ?? /* @__PURE__ */ new Date();
    const nowMs = now.getTime();
    const key = this.normalizePharmacyId(params.pharmacyId);
    const state = this.getOrCreateState(key, now);
    const recent = this.pruneMinuteWindow(key, nowMs);
    if (!isFeatureEnabled(state.policy, params.feature)) {
      state.usage.blockedCalls += 1;
      state.usage.lastErrorCode = "ai_feature_disabled";
      this.persistToDisk();
      return {
        allowed: false,
        statusCode: 403,
        errorCode: "ai_feature_disabled",
        message: `AI feature "${params.feature}" is currently disabled in Pharmacy Settings.`,
        summary: this.getUsageSummary(key, now)
      };
    }
    if (recent.length >= state.policy.maxCallsPerMinute) {
      state.usage.blockedCalls += 1;
      state.usage.lastErrorCode = "rate_limit_minute";
      this.persistToDisk();
      return {
        allowed: false,
        statusCode: 429,
        errorCode: "rate_limit_minute",
        message: `AI rate limit reached (${state.policy.maxCallsPerMinute} calls/minute). Using standard search/rules until cooldown resets.`,
        summary: this.getUsageSummary(key, now)
      };
    }
    if (state.usage.totalCalls >= state.policy.maxDailyCalls) {
      state.usage.blockedCalls += 1;
      state.usage.lastErrorCode = "daily_quota_exceeded";
      this.persistToDisk();
      return {
        allowed: false,
        statusCode: 429,
        errorCode: "daily_quota_exceeded",
        message: `Daily AI call limit of ${state.policy.maxDailyCalls} calls reached. Standard search and reports continue to work normally.`,
        summary: this.getUsageSummary(key, now)
      };
    }
    if (state.usage.estimatedCostInr >= state.policy.dailyBudgetInr) {
      state.usage.blockedCalls += 1;
      state.usage.lastErrorCode = "daily_budget_exceeded";
      this.persistToDisk();
      return {
        allowed: false,
        statusCode: 429,
        errorCode: "daily_budget_exceeded",
        message: `Daily AI estimated cost cap (\u20B9${state.policy.dailyBudgetInr.toFixed(2)}) reached.`,
        summary: this.getUsageSummary(key, now)
      };
    }
    const todayIst = getKolkataDateKey(now);
    this.pruneGlobalWindow(nowMs, todayIst);
    if (this.globalMinuteWindow.length >= this.maxGlobalPerMinute) {
      state.usage.blockedCalls += 1;
      state.usage.lastErrorCode = "rate_limit_minute";
      this.persistToDisk();
      return {
        allowed: false,
        statusCode: 429,
        errorCode: "rate_limit_minute",
        message: "AI service is temporarily busy. Please try again in a moment.",
        summary: this.getUsageSummary(key, now)
      };
    }
    if (this.globalDailyCalls >= this.maxGlobalDailyCalls) {
      state.usage.blockedCalls += 1;
      state.usage.lastErrorCode = "daily_quota_exceeded";
      this.persistToDisk();
      return {
        allowed: false,
        statusCode: 429,
        errorCode: "daily_quota_exceeded",
        message: "Daily AI service safety cap reached for this instance. Standard search and reports continue normally.",
        summary: this.getUsageSummary(key, now)
      };
    }
    this.tokenSeq += 1;
    const reservationToken = `${key}_${nowMs}_${this.tokenSeq}`;
    recent.push({ token: reservationToken, ts: nowMs });
    this.minuteWindowByPharmacy.set(key, recent);
    this.globalMinuteWindow.push(nowMs);
    this.globalDailyCalls += 1;
    state.usage.totalCalls += 1;
    state.usage.byFeature[params.feature] = (state.usage.byFeature[params.feature] || 0) + 1;
    state.usage.lastCallAt = now.toISOString();
    state.usage.lastErrorCode = null;
    this.persistToDisk();
    return {
      allowed: true,
      reservationToken,
      summary: this.getUsageSummary(key, now)
    };
  }
  recordCompletion(params) {
    const now = params.now ?? /* @__PURE__ */ new Date();
    const key = this.normalizePharmacyId(params.pharmacyId);
    const state = this.getOrCreateState(key, now);
    if (params.refundSlot) {
      state.usage.totalCalls = Math.max(0, state.usage.totalCalls - 1);
      state.usage.byFeature[params.feature] = Math.max(
        0,
        (state.usage.byFeature[params.feature] || 0) - 1
      );
      this.globalDailyCalls = Math.max(0, this.globalDailyCalls - 1);
      const recent = this.minuteWindowByPharmacy.get(key) || [];
      let removedTs;
      if (params.reservationToken) {
        const idx = recent.findIndex((entry) => entry.token === params.reservationToken);
        if (idx >= 0) {
          removedTs = recent.splice(idx, 1)[0]?.ts;
        }
      } else if (recent.length > 0) {
        removedTs = recent.pop()?.ts;
      }
      this.minuteWindowByPharmacy.set(key, recent);
      if (removedTs !== void 0) {
        const globalIdx = this.globalMinuteWindow.indexOf(removedTs);
        if (globalIdx >= 0) {
          this.globalMinuteWindow.splice(globalIdx, 1);
        }
      }
    } else {
      const inTok = Math.max(0, Math.round(params.inputTokens));
      const outTok = Math.max(0, Math.round(params.outputTokens));
      const addUsd = estimateCostUsdFromTokens(inTok, outTok);
      const addInr = Number((addUsd * USD_TO_INR_ESTIMATE).toFixed(4));
      state.usage.estimatedInputTokens += inTok;
      state.usage.estimatedOutputTokens += outTok;
      state.usage.estimatedCostUsd = Number((state.usage.estimatedCostUsd + addUsd).toFixed(6));
      state.usage.estimatedCostInr = Number((state.usage.estimatedCostInr + addInr).toFixed(4));
    }
    if (params.errorCode) {
      state.usage.lastErrorCode = params.errorCode;
    }
    this.persistToDisk();
    return this.getUsageSummary(key, now);
  }
};
var aiControlsManager = new AiControlsManager();

// server/aiService.ts
import { GoogleGenAI } from "@google/genai";
import { z as z2 } from "zod";
function getGeminiClient() {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    throw new Error("API_KEY_MISSING");
  }
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        "User-Agent": "aistudio-build"
      }
    }
  });
}
function getAudioTranscribeClient() {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    throw new Error("API_KEY_MISSING");
  }
  return new GoogleGenAI({
    apiKey,
    apiVersion: "v1beta",
    httpOptions: {
      headers: {
        "User-Agent": "aistudio-build"
      }
    }
  });
}
var PHARMACY_SAFETY_NOTICE = "AI assists data extraction and search only. The Pharmacy Owner must review and confirm every field before saving. Medical Zen AI never recommends medicine substitutions or clinical/dispensing decisions.";
var IdentifyPhotoRequestSchema = z2.object({
  pharmacyId: z2.string().trim().max(80).optional().nullable(),
  imageBase64: z2.string().min(32).max(85e5),
  mimeType: z2.enum(["image/jpeg", "image/png", "image/webp"])
});
var CatalogueAssistRequestSchema = z2.object({
  pharmacyId: z2.string().trim().max(80).optional().nullable(),
  name: z2.string().trim().max(180).optional().default(""),
  genericName: z2.string().trim().max(240).optional().default(""),
  strength: z2.string().trim().max(80).optional().default(""),
  dosageForm: z2.string().trim().max(40).optional().default(""),
  manufacturer: z2.string().trim().max(160).optional().default(""),
  packSize: z2.string().trim().max(100).optional().default(""),
  hsnCode: z2.string().trim().max(16).optional().default(""),
  mrpRupees: z2.number().nonnegative().max(1e6).optional().nullable(),
  barcode: z2.string().trim().max(48).optional().default(""),
  packConfigConfirmed: z2.boolean().optional().default(false)
});
var TranscribeSearchRequestSchema = z2.object({
  pharmacyId: z2.string().trim().max(80).optional().nullable(),
  audioBase64: z2.string().min(32).max(45e5),
  mimeType: z2.enum([
    "audio/webm",
    "audio/webm;codecs=opus",
    "audio/mp4",
    "audio/ogg",
    "audio/ogg;codecs=opus",
    "audio/wav",
    "audio/mpeg"
  ]),
  languageHint: z2.enum(["auto", "en-IN", "hi-IN"]).optional().default("auto")
});
var InsightsSummaryRequestSchema = z2.object({
  pharmacyId: z2.string().trim().max(80).optional().nullable(),
  language: z2.enum(["en", "hi"]).optional().default("en"),
  branchLabel: z2.string().trim().max(120),
  rangeLabel: z2.string().trim().max(120),
  metrics: z2.object({
    todaySalesInr: z2.number().finite(),
    periodNetSalesInr: z2.number().finite(),
    grossMarginPercent: z2.number().finite(),
    expiredStockLossInr: z2.number().finite(),
    nearExpiry30CostInr: z2.number().finite(),
    stockoutCount: z2.number().int().min(0),
    lowStockCount: z2.number().int().min(0),
    slowMovingCount: z2.number().int().min(0),
    reorderUrgentCount: z2.number().int().min(0),
    delayedSupplierCount: z2.number().int().min(0)
  }),
  findings: z2.array(
    z2.object({
      category: z2.string().trim().max(60),
      title: z2.string().trim().max(140),
      summary: z2.string().trim().max(450),
      evidence: z2.string().trim().max(300)
    })
  ).max(8)
});
function extractJsonObject(raw) {
  const cleaned = raw.trim();
  try {
    return JSON.parse(cleaned);
  } catch {
    const match = cleaned.match(/\{[\s\S]*\}/);
    if (!match) throw new Error("Malformed JSON output from model");
    return JSON.parse(match[0]);
  }
}
var AI_REQUEST_TIMEOUT_MS = 6500;
async function withTimeout(promise, timeoutMs = AI_REQUEST_TIMEOUT_MS, message = "AI request timed out") {
  let timer;
  try {
    return await Promise.race([
      promise,
      new Promise((_, reject) => {
        timer = setTimeout(() => {
          const timeoutErr = new Error(message);
          timeoutErr.isTimeout = true;
          timeoutErr.status = 504;
          reject(timeoutErr);
        }, timeoutMs);
      })
    ]);
  } finally {
    if (timer !== void 0) clearTimeout(timer);
  }
}
async function runWithTransientRetry(fn, maxRetries = 1) {
  let attempt = 0;
  let lastErr;
  while (attempt <= maxRetries) {
    try {
      return await fn();
    } catch (err) {
      lastErr = err;
      if (err?.isTimeout || err?.name === "AbortError") break;
      const status = Number(err?.status || err?.code || 0);
      const isTransient = status === 429 || status >= 500 && status <= 599;
      if (!isTransient || attempt === maxRetries) break;
      await new Promise((r) => setTimeout(r, 600 * (attempt + 1)));
    }
    attempt += 1;
  }
  throw lastErr;
}
async function runPhotoOcrExtraction(rawBody, verifiedPharmacyId, controls = aiControlsManager) {
  const parsedBody = IdentifyPhotoRequestSchema.safeParse(rawBody);
  if (!parsedBody.success) {
    return {
      status: 400,
      body: {
        error: "invalid-argument",
        message: "Provide valid base64 JPEG/PNG/WebP image under 6MB."
      }
    };
  }
  const pharmacyId = verifiedPharmacyId || parsedBody.data.pharmacyId || "";
  if (!/^[a-zA-Z0-9_-]{1,128}$/.test(pharmacyId)) {
    return {
      status: 400,
      body: {
        error: "pharmacy-id-required",
        message: "A valid pharmacyId is required."
      }
    };
  }
  const { imageBase64, mimeType } = parsedBody.data;
  const gate = controls.checkAndConsume({
    pharmacyId,
    feature: "photo_ocr"
  });
  if (!gate.allowed) {
    return {
      status: gate.statusCode || 429,
      body: {
        error: gate.errorCode || "resource-exhausted",
        message: gate.message,
        usage: gate.summary
      }
    };
  }
  let ai;
  try {
    ai = getGeminiClient();
  } catch {
    const refunded = controls.recordCompletion({
      pharmacyId,
      feature: "photo_ocr",
      inputTokens: 0,
      outputTokens: 0,
      errorCode: "api_key_missing",
      refundSlot: true,
      reservationToken: gate.reservationToken
    });
    return {
      status: 503,
      body: {
        error: "api_key_missing",
        message: "Gemini API key is not configured on the server. Enter medicine details or search the catalogue manually.",
        usage: refunded
      }
    };
  }
  const base64Data = imageBase64.replace(/^data:image\/[a-zA-Z0-9+.-]+;base64,/, "");
  const promptText = 'Read ONLY text physically printed on this medicine box, blister strip, or bottle. Do NOT guess, extrapolate, or recommend alternative/substitute medicines or clinical usage. Extract: brandName, genericSalt, strength (e.g. "650 mg"), dosageForm (tablet|capsule|syrup|injection|cream|drops|other), manufacturer, packSize (e.g. "15 tablets per strip"), mrpText, batchNumber, mfgDate (YYYY-MM-DD or MM/YYYY), expiryDate (YYYY-MM-DD using last day of month if MM/YYYY printed), confidence ("high"|"medium"|"low"), unreadableFields (array of field names not clearly visible), and uncertainFields (array of {field, reason} where print is blurred, glare-obscured, or ambiguous). Use null for any field not clearly printed.';
  try {
    const interaction = await runWithTransientRetry(
      () => withTimeout(
        ai.interactions.create({
          model: "gemini-4-hydrogen",
          store: false,
          system_instruction: "You are a strict pharmacy optical character reader. Only transcribe printed packaging text. Never suggest clinical advice or therapeutic substitutes.",
          input: [
            { type: "image", data: base64Data, mime_type: mimeType },
            { type: "text", text: promptText }
          ],
          response_format: {
            type: "text",
            mime_type: "application/json",
            schema: {
              type: "object",
              properties: {
                brandName: { type: ["string", "null"] },
                genericSalt: { type: ["string", "null"] },
                strength: { type: ["string", "null"] },
                dosageForm: { type: ["string", "null"] },
                manufacturer: { type: ["string", "null"] },
                packSize: { type: ["string", "null"] },
                mrpText: { type: ["string", "null"] },
                batchNumber: { type: ["string", "null"] },
                mfgDate: { type: ["string", "null"] },
                expiryDate: { type: ["string", "null"] },
                confidence: { type: "string", enum: ["high", "medium", "low"] },
                unreadableFields: { type: "array", items: { type: "string" } },
                uncertainFields: {
                  type: "array",
                  items: {
                    type: "object",
                    properties: {
                      field: { type: "string" },
                      reason: { type: "string" }
                    },
                    required: ["field", "reason"]
                  }
                }
              },
              required: ["confidence", "unreadableFields"]
            }
          }
        }),
        AI_REQUEST_TIMEOUT_MS,
        "Photo extraction timed out"
      )
    );
    const rawOutput = interaction.output_text ?? "";
    const parsedJson = extractJsonObject(rawOutput);
    const numericConf = parsedJson.confidence === "high" ? 0.85 : parsedJson.confidence === "medium" ? 0.6 : 0.35;
    const mrpParsed = parsedJson.mrpText ? parseFloat(String(parsedJson.mrpText).replace(/[^0-9.-]/g, "")) : null;
    const validated = validateOcrExtraction({
      brandName: parsedJson.brandName,
      genericSalt: parsedJson.genericSalt,
      strength: parsedJson.strength,
      dosageForm: parsedJson.dosageForm,
      manufacturer: parsedJson.manufacturer,
      batchNumber: parsedJson.batchNumber,
      mfgDate: parsedJson.mfgDate,
      expiryDate: parsedJson.expiryDate,
      mrp: Number.isFinite(mrpParsed) ? mrpParsed : null,
      mrpText: parsedJson.mrpText,
      confidence: numericConf
    });
    const missingFields = [];
    if (!validated.brandName) missingFields.push("brandName");
    if (!validated.genericSalt) missingFields.push("genericSalt");
    if (!validated.strength) missingFields.push("strength");
    if (!validated.manufacturer) missingFields.push("manufacturer");
    if (!parsedJson.packSize) missingFields.push("packSize");
    if (validated.mrp === null) missingFields.push("mrp");
    if (!validated.batchNumber) missingFields.push("batchNumber");
    if (!validated.expiryDate) missingFields.push("expiryDate");
    const uncertainFields = Array.isArray(parsedJson.uncertainFields) ? parsedJson.uncertainFields.filter((u) => u && typeof u.field === "string" && typeof u.reason === "string").slice(0, 10) : [];
    const usageSummary = controls.recordCompletion({
      pharmacyId,
      feature: "photo_ocr",
      inputTokens: 1100 + estimateTokensFromChars(promptText.length),
      outputTokens: estimateTokensFromChars(rawOutput.length)
    });
    return {
      status: 200,
      body: {
        source: "ai_extracted",
        verified: false,
        safetyNotice: PHARMACY_SAFETY_NOTICE,
        usage: usageSummary,
        data: {
          ...parsedJson,
          brandName: validated.brandName || parsedJson.brandName || null,
          genericSalt: validated.genericSalt || parsedJson.genericSalt || null,
          strength: validated.strength || parsedJson.strength || null,
          dosageForm: validated.dosageForm,
          manufacturer: validated.manufacturer || parsedJson.manufacturer || null,
          batchNumber: validated.batchNumber,
          mfgDate: validated.mfgDate,
          expiryDate: validated.expiryDate,
          mrp: validated.mrp,
          confidenceScore: validated.confidence,
          requiresConfirmation: true,
          warnings: validated.warnings,
          missingFields,
          uncertainFields,
          brand_name: validated.brandName || parsedJson.brandName || null,
          generic_name: validated.genericSalt || parsedJson.genericSalt || null,
          dosage_form: validated.dosageForm,
          batch_number: validated.batchNumber,
          mfg_date: validated.mfgDate,
          expiry_date: validated.expiryDate,
          mrp_text: parsedJson.mrpText ?? null,
          unreadable_fields: parsedJson.unreadableFields ?? []
        }
      }
    };
  } catch (err) {
    const isTimeout = Boolean(err?.isTimeout);
    const updatedUsage = controls.recordCompletion({
      pharmacyId,
      feature: "photo_ocr",
      inputTokens: 600,
      outputTokens: 0,
      errorCode: isTimeout ? "ocr_timeout" : "ocr_failed"
    });
    return {
      status: isTimeout ? 504 : 500,
      body: {
        error: isTimeout ? "ai_timeout" : "parse_failed",
        message: isTimeout ? "Photo extraction timed out. Enter details manually or search the catalogue." : "Could not extract medicine details from photo. Enter manually.",
        usage: updatedUsage
      }
    };
  }
}
async function runCatalogueAssist(rawBody, verifiedPharmacyId, controls = aiControlsManager) {
  const parsed = CatalogueAssistRequestSchema.safeParse(rawBody);
  if (!parsed.success) {
    return {
      status: 400,
      body: {
        error: "invalid-argument",
        message: "Invalid medicine details for catalogue assistance."
      }
    };
  }
  const pharmacyId = verifiedPharmacyId || parsed.data.pharmacyId || "";
  if (!/^[a-zA-Z0-9_-]{1,128}$/.test(pharmacyId)) {
    return {
      status: 400,
      body: {
        error: "pharmacy-id-required",
        message: "A valid pharmacyId is required."
      }
    };
  }
  const input = { ...parsed.data, pharmacyId };
  await medicineReferenceIndex.loadFromGzipCsv(getDefaultDatasetPath());
  const missingFields = [];
  if (!input.name) missingFields.push("brandName");
  if (!input.genericName) missingFields.push("genericName");
  if (!input.strength || input.strength.toLowerCase() === "standard") missingFields.push("strength");
  if (!input.manufacturer) missingFields.push("manufacturer");
  if (!input.packSize) missingFields.push("packSize");
  if (!input.packConfigConfirmed) missingFields.push("packConfigConfirmed");
  if (!input.hsnCode) missingFields.push("hsnCode");
  if (!input.mrpRupees || input.mrpRupees <= 0) missingFields.push("mrp");
  if (!input.barcode) missingFields.push("barcode");
  const querySeed = [input.name, input.strength, input.genericName].filter(Boolean).join(" ").trim();
  const deterministicMatch = querySeed ? medicineReferenceIndex.searchRanked(querySeed, {
    limit: 8,
    expectedStrength: input.strength || null,
    expectedDosageForm: input.dosageForm || null,
    expectedManufacturer: input.manufacturer || null
  }) : null;
  const candidates = (deterministicMatch?.candidates || []).map((c) => ({
    ...c.record,
    score: c.score,
    matchConfidence: c.confidence,
    warnings: c.warnings
  }));
  const buildLocalFallbackResponse = (fallbackReason, usage) => ({
    status: 200,
    body: {
      aiUsed: false,
      fallbackUsed: true,
      fallbackReason,
      requiresConfirmation: true,
      safetyNotice: PHARMACY_SAFETY_NOTICE,
      missingFields,
      uncertainFields: [],
      suggestedEnrichment: candidates[0] ? {
        brandName: candidates[0].brandName,
        genericName: candidates[0].genericSalt || null,
        strength: candidates[0].strength || null,
        dosageForm: candidates[0].dosageForm || null,
        manufacturer: candidates[0].manufacturer || null,
        packSize: candidates[0].packSize || null,
        mrpRupees: candidates[0].mrp > 0 ? candidates[0].mrp : null,
        hsnCode: "30049099"
      } : null,
      candidates,
      notes: fallbackReason || "Matched against 2,53,973+ Indian Medicine Reference Index.",
      usage
    }
  });
  const gate = controls.checkAndConsume({
    pharmacyId: input.pharmacyId,
    feature: "catalogue_assist"
  });
  if (!gate.allowed) {
    return buildLocalFallbackResponse(gate.message || "AI catalogue assist disabled or quota reached", gate.summary);
  }
  let ai;
  try {
    ai = getGeminiClient();
  } catch {
    const refunded = controls.recordCompletion({
      pharmacyId: input.pharmacyId,
      feature: "catalogue_assist",
      inputTokens: 0,
      outputTokens: 0,
      errorCode: "api_key_missing",
      refundSlot: true,
      reservationToken: gate.reservationToken
    });
    return buildLocalFallbackResponse("Gemini API key missing on server \u2014 using local reference index only.", refunded);
  }
  const candidateSnapshot = candidates.slice(0, 5).map((c) => ({
    id: c.id,
    brandName: c.brandName,
    genericSalt: c.genericSalt,
    strength: c.strength,
    dosageForm: c.dosageForm,
    manufacturer: c.manufacturer,
    packSize: c.packSize,
    mrp: c.mrp,
    score: c.score
  }));
  const prompt = `Audit this pharmacy SKU entry and help normalize/flag missing or ambiguous metadata.
Entered SKU: ${JSON.stringify({
    name: input.name,
    genericName: input.genericName,
    strength: input.strength,
    dosageForm: input.dosageForm,
    manufacturer: input.manufacturer,
    packSize: input.packSize,
    hsnCode: input.hsnCode,
    mrpRupees: input.mrpRupees
  })}
Top 250k Indian reference candidates: ${JSON.stringify(candidateSnapshot)}

Rules:
1. ONLY suggest field values explicitly present in the entered SKU or a matching reference candidate of the SAME medicine brand/formulation.
2. NEVER suggest substituting a different medicine or brand.
3. List missingFields and uncertainFields (any mismatch or ambiguity between entered data and candidates).
4. Suggest standard Indian HSN code (30049099 for allopathic formulations, 3002 for vaccines/sera, 3005 for dressings) only if missing.`;
  try {
    const interaction = await runWithTransientRetry(
      () => withTimeout(
        ai.interactions.create({
          model: "gemini-4-hydrogen",
          store: false,
          system_instruction: "You are a pharmacy inventory metadata assistant. Never recommend therapeutic substitutes, clinical guidance, or dispensing decisions.",
          input: prompt,
          response_format: {
            type: "text",
            mime_type: "application/json",
            schema: {
              type: "object",
              properties: {
                normalizedSearchQuery: { type: "string" },
                hsnSuggestion: { type: ["string", "null"] },
                uncertainFields: {
                  type: "array",
                  items: {
                    type: "object",
                    properties: {
                      field: { type: "string" },
                      reason: { type: "string" }
                    },
                    required: ["field", "reason"]
                  }
                },
                reviewNote: { type: "string" }
              },
              required: ["normalizedSearchQuery", "uncertainFields", "reviewNote"]
            }
          }
        }),
        AI_REQUEST_TIMEOUT_MS,
        "Catalogue AI assist timed out"
      )
    );
    const rawOutput = interaction.output_text ?? "";
    const aiOut = extractJsonObject(rawOutput);
    const extraQuery = typeof aiOut.normalizedSearchQuery === "string" && aiOut.normalizedSearchQuery.trim().length >= 2 && aiOut.normalizedSearchQuery.trim().toLowerCase() !== querySeed.toLowerCase() ? medicineReferenceIndex.searchRanked(aiOut.normalizedSearchQuery.trim(), { limit: 6 }).candidates : [];
    const mergedMap = /* @__PURE__ */ new Map();
    for (const c of candidates) mergedMap.set(String(c.id), c);
    for (const c of extraQuery) {
      if (!mergedMap.has(String(c.record.id))) {
        mergedMap.set(String(c.record.id), {
          ...c.record,
          score: c.score,
          matchConfidence: c.confidence,
          warnings: c.warnings
        });
      }
    }
    const mergedCandidates = Array.from(mergedMap.values()).slice(0, 8);
    const best = mergedCandidates[0] || null;
    const usageSummary = controls.recordCompletion({
      pharmacyId: input.pharmacyId,
      feature: "catalogue_assist",
      inputTokens: estimateTokensFromChars(prompt.length),
      outputTokens: estimateTokensFromChars(rawOutput.length)
    });
    return {
      status: 200,
      body: {
        aiUsed: true,
        fallbackUsed: false,
        fallbackReason: null,
        requiresConfirmation: true,
        safetyNotice: PHARMACY_SAFETY_NOTICE,
        missingFields,
        uncertainFields: Array.isArray(aiOut.uncertainFields) ? aiOut.uncertainFields : [],
        suggestedEnrichment: best ? {
          brandName: best.brandName,
          genericName: best.genericSalt || null,
          strength: best.strength || null,
          dosageForm: best.dosageForm || null,
          manufacturer: best.manufacturer || null,
          packSize: best.packSize || null,
          mrpRupees: best.mrp > 0 ? best.mrp : null,
          hsnCode: typeof aiOut.hsnSuggestion === "string" && /^\d{4,8}$/.test(aiOut.hsnSuggestion.trim()) ? aiOut.hsnSuggestion.trim() : "30049099"
        } : null,
        candidates: mergedCandidates,
        notes: typeof aiOut.reviewNote === "string" ? aiOut.reviewNote : "Review candidate matches before saving.",
        usage: usageSummary
      }
    };
  } catch {
    const usage = controls.recordCompletion({
      pharmacyId: input.pharmacyId,
      feature: "catalogue_assist",
      inputTokens: estimateTokensFromChars(prompt.length),
      outputTokens: 0,
      errorCode: "catalogue_assist_failed"
    });
    return buildLocalFallbackResponse(
      "AI is temporarily unavailable \u2014 showing local 250k index matches.",
      usage
    );
  }
}
async function runVoiceSearchTranscription(rawBody, verifiedPharmacyId, controls = aiControlsManager) {
  const parsed = TranscribeSearchRequestSchema.safeParse(rawBody);
  if (!parsed.success) {
    return {
      status: 400,
      body: {
        error: "invalid-argument",
        message: "Provide a short valid audio clip (webm/mp4/ogg/wav/mp3 under 3MB)."
      }
    };
  }
  const pharmacyId = verifiedPharmacyId || parsed.data.pharmacyId || "";
  if (!/^[a-zA-Z0-9_-]{1,128}$/.test(pharmacyId)) {
    return {
      status: 400,
      body: {
        error: "pharmacy-id-required",
        message: "A valid pharmacyId is required."
      }
    };
  }
  const { audioBase64, mimeType, languageHint } = parsed.data;
  const gate = controls.checkAndConsume({
    pharmacyId,
    feature: "voice_transcribe"
  });
  if (!gate.allowed) {
    return {
      status: gate.statusCode || 429,
      body: {
        error: gate.errorCode || "resource-exhausted",
        message: gate.message,
        usage: gate.summary
      }
    };
  }
  let audioAi;
  let textAi;
  try {
    audioAi = getAudioTranscribeClient();
    textAi = getGeminiClient();
  } catch {
    const refunded = controls.recordCompletion({
      pharmacyId,
      feature: "voice_transcribe",
      inputTokens: 0,
      outputTokens: 0,
      errorCode: "api_key_missing",
      refundSlot: true,
      reservationToken: gate.reservationToken
    });
    return {
      status: 503,
      body: {
        error: "api_key_missing",
        message: "Voice transcription AI is unavailable (API key not configured). Use normal text search instead.",
        usage: refunded
      }
    };
  }
  const base64Audio = audioBase64.replace(/^data:audio\/[a-zA-Z0-9.+;=_-]+;base64,/, "");
  const cleanMime = mimeType.split(";")[0];
  try {
    const transcribePrompt = languageHint === "hi-IN" ? "Transcribe the spoken Hindi or Hinglish pharmacy medicine search request verbatim." : languageHint === "en-IN" ? "Transcribe the spoken Indian English pharmacy medicine search request verbatim." : "Transcribe the spoken Hindi or English pharmacy medicine search request verbatim.";
    const interaction = await runWithTransientRetry(
      () => withTimeout(
        audioAi.interactions.create({
          model: "gemini-3.5-transcribe",
          store: false,
          input: [
            { type: "audio", data: base64Audio, mime_type: cleanMime },
            { type: "text", text: transcribePrompt }
          ]
        }),
        AI_REQUEST_TIMEOUT_MS,
        "Voice transcription timed out"
      )
    );
    const rawTranscript = String(interaction.output_text ?? "").trim();
    if (!rawTranscript) {
      const usage = controls.recordCompletion({
        pharmacyId,
        feature: "voice_transcribe",
        inputTokens: 350,
        outputTokens: 0,
        errorCode: "empty_transcript"
      });
      return {
        status: 422,
        body: {
          error: "empty_transcript",
          message: "No speech detected in audio. Try speaking clearly or type in the search box.",
          usage
        }
      };
    }
    let suggestedQuery = rawTranscript;
    let detectedLanguage = /[\u0900-\u097F]/.test(rawTranscript) ? "hi-IN" : "en-IN";
    let normOutTokens = 0;
    try {
      const normRes = await withTimeout(
        textAi.interactions.create({
          model: "gemini-4-hydrogen",
          store: false,
          system_instruction: 'Extract only the medicine brand name, generic salt, or strength mentioned in a spoken Hindi/English pharmacy search transcript into an English/Romanized search query. Remove filler words like "dawai", "goli", "chahiye", "search", "open", "please", "dikhao". Never substitute a different medicine.',
          input: `Transcript: "${rawTranscript}"`,
          response_format: {
            type: "text",
            mime_type: "application/json",
            schema: {
              type: "object",
              properties: {
                suggestedQuery: { type: "string" },
                detectedLanguage: { type: "string", enum: ["en-IN", "hi-IN", "mixed"] }
              },
              required: ["suggestedQuery", "detectedLanguage"]
            }
          }
        }),
        4e3,
        "Voice query normalization timed out"
      );
      const normText = String(normRes.output_text ?? "");
      normOutTokens = estimateTokensFromChars(normText.length);
      const normJson = extractJsonObject(normText);
      if (typeof normJson.suggestedQuery === "string" && normJson.suggestedQuery.trim()) {
        suggestedQuery = normJson.suggestedQuery.trim().slice(0, 120);
      }
      if (normJson.detectedLanguage === "hi-IN" || normJson.detectedLanguage === "en-IN" || normJson.detectedLanguage === "mixed") {
        detectedLanguage = normJson.detectedLanguage;
      }
    } catch {
    }
    const usageSummary = controls.recordCompletion({
      pharmacyId,
      feature: "voice_transcribe",
      inputTokens: 450 + estimateTokensFromChars(rawTranscript.length),
      outputTokens: estimateTokensFromChars(rawTranscript.length) + normOutTokens
    });
    return {
      status: 200,
      body: {
        transcript: rawTranscript,
        suggestedQuery,
        detectedLanguage,
        requiresConfirmation: true,
        safetyNotice: "Verify recognized speech as a search query before selecting any medicine.",
        usage: usageSummary
      }
    };
  } catch (err) {
    const isTimeout = Boolean(err?.isTimeout);
    const usage = controls.recordCompletion({
      pharmacyId,
      feature: "voice_transcribe",
      inputTokens: 350,
      outputTokens: 0,
      errorCode: isTimeout ? "transcribe_timeout" : "transcribe_failed"
    });
    return {
      status: isTimeout ? 504 : 500,
      body: {
        error: isTimeout ? "ai_timeout" : "transcribe_failed",
        message: isTimeout ? "Voice transcription timed out. Please use normal text search." : "Voice transcription failed. Please use normal text search.",
        usage
      }
    };
  }
}
async function runAiBusinessInsights(rawBody, verifiedPharmacyId, controls = aiControlsManager) {
  const parsed = InsightsSummaryRequestSchema.safeParse(rawBody);
  if (!parsed.success) {
    return {
      status: 400,
      body: {
        error: "invalid-argument",
        message: "Invalid aggregate business metrics payload."
      }
    };
  }
  const pharmacyId = verifiedPharmacyId || parsed.data.pharmacyId || "";
  if (!/^[a-zA-Z0-9_-]{1,128}$/.test(pharmacyId)) {
    return {
      status: 400,
      body: {
        error: "pharmacy-id-required",
        message: "A valid pharmacyId is required."
      }
    };
  }
  const data = { ...parsed.data, pharmacyId };
  const fallbackSummary = data.findings.map((f) => `${f.title}: ${f.summary}`).join(" ") || "All monitored operational metrics are within normal thresholds.";
  const gate = controls.checkAndConsume({
    pharmacyId: data.pharmacyId,
    feature: "insights_summary"
  });
  if (!gate.allowed) {
    return {
      status: 200,
      body: {
        aiUsed: false,
        fallbackUsed: true,
        fallbackReason: gate.message,
        narrative: fallbackSummary,
        uncertaintyDisclaimer: "Summary derived deterministically from persisted pharmacy records. Figures reflect historical transactions, not guaranteed future demand.",
        usage: gate.summary
      }
    };
  }
  let ai;
  try {
    ai = getGeminiClient();
  } catch {
    const refunded = controls.recordCompletion({
      pharmacyId: data.pharmacyId,
      feature: "insights_summary",
      inputTokens: 0,
      outputTokens: 0,
      errorCode: "api_key_missing",
      refundSlot: true,
      reservationToken: gate.reservationToken
    });
    return {
      status: 200,
      body: {
        aiUsed: false,
        fallbackUsed: true,
        fallbackReason: "Gemini API key missing on server \u2014 using deterministic operational summary.",
        narrative: fallbackSummary,
        uncertaintyDisclaimer: "Summary derived deterministically from persisted pharmacy records. Figures reflect historical transactions, not guaranteed future demand.",
        usage: refunded
      }
    };
  }
  const langLabel = data.language === "hi" ? "Hindi (simple Devanagari business phrasing)" : "clear Indian pharmacy English";
  const prompt = `Summarize these sanitized pharmacy analytics in 3-5 short plain-language operational bullets in ${langLabel}.
Branch: ${data.branchLabel} \xB7 Period: ${data.rangeLabel}
Aggregate Metrics: ${JSON.stringify(data.metrics)}
Grounded Findings: ${JSON.stringify(data.findings)}

Strict rules:
- Only cite numbers and facts present in Aggregate Metrics / Grounded Findings.
- Do NOT predict exact future profits or present forecasts as guaranteed outcomes.
- Remind that purchase orders require Owner approval.
- Do NOT give medical or clinical advice.`;
  try {
    const interaction = await runWithTransientRetry(
      () => withTimeout(
        ai.interactions.create({
          model: "gemini-4-hydrogen",
          store: false,
          system_instruction: "You are an analytical pharmacy operations advisor. Summarize only provided quantitative facts concisely with appropriate uncertainty caveats.",
          input: prompt,
          response_format: {
            type: "text",
            mime_type: "application/json",
            schema: {
              type: "object",
              properties: {
                headline: { type: "string" },
                bullets: { type: "array", items: { type: "string" } },
                uncertaintyDisclaimer: { type: "string" }
              },
              required: ["headline", "bullets", "uncertaintyDisclaimer"]
            }
          }
        }),
        AI_REQUEST_TIMEOUT_MS,
        "AI insights summary timed out"
      )
    );
    const rawOutput = interaction.output_text ?? "";
    const parsedOut = extractJsonObject(rawOutput);
    const usage = controls.recordCompletion({
      pharmacyId: data.pharmacyId,
      feature: "insights_summary",
      inputTokens: estimateTokensFromChars(prompt.length),
      outputTokens: estimateTokensFromChars(rawOutput.length)
    });
    const bullets = Array.isArray(parsedOut.bullets) ? parsedOut.bullets.map((b) => String(b).trim()).filter(Boolean).slice(0, 6) : [];
    return {
      status: 200,
      body: {
        aiUsed: true,
        fallbackUsed: false,
        fallbackReason: null,
        headline: typeof parsedOut.headline === "string" ? parsedOut.headline : "Operational Summary",
        bullets,
        narrative: bullets.join(" \xB7 ") || fallbackSummary,
        uncertaintyDisclaimer: typeof parsedOut.uncertaintyDisclaimer === "string" ? parsedOut.uncertaintyDisclaimer : "Based solely on persisted historical records; forecasts and replenishment estimates are not guaranteed outcomes.",
        usage
      }
    };
  } catch {
    const usage = controls.recordCompletion({
      pharmacyId: data.pharmacyId,
      feature: "insights_summary",
      inputTokens: estimateTokensFromChars(prompt.length),
      outputTokens: 0,
      errorCode: "insights_failed"
    });
    return {
      status: 200,
      body: {
        aiUsed: false,
        fallbackUsed: true,
        fallbackReason: "AI summary is temporarily unavailable \u2014 displaying deterministic findings.",
        narrative: fallbackSummary,
        uncertaintyDisclaimer: "Summary derived deterministically from persisted pharmacy records. Figures reflect historical transactions, not guaranteed future demand.",
        usage
      }
    };
  }
}

// server/auth.ts
import crypto from "node:crypto";

// server/security.ts
var BoundedLruCache = class {
  constructor(maxEntries) {
    this.store = /* @__PURE__ */ new Map();
    if (!Number.isInteger(maxEntries) || maxEntries < 1) {
      throw new Error("BoundedLruCache maxEntries must be a positive integer");
    }
    this.maxEntries = maxEntries;
  }
  get(key, nowMs = Date.now()) {
    const entry = this.store.get(key);
    if (!entry) return void 0;
    if (entry.expiresAtMs <= nowMs) {
      this.store.delete(key);
      return void 0;
    }
    this.store.delete(key);
    this.store.set(key, entry);
    return entry.value;
  }
  set(key, value, ttlMs, nowMs = Date.now()) {
    if (this.store.has(key)) {
      this.store.delete(key);
    }
    while (this.store.size >= this.maxEntries) {
      const oldestKey = this.store.keys().next().value;
      if (oldestKey === void 0) break;
      this.store.delete(oldestKey);
    }
    this.store.set(key, {
      value,
      expiresAtMs: nowMs + Math.max(0, ttlMs)
    });
  }
  delete(key) {
    this.store.delete(key);
  }
  clear() {
    this.store.clear();
  }
  get size() {
    return this.store.size;
  }
};
var SlidingWindowRateLimiter = class {
  constructor(options) {
    this.buckets = /* @__PURE__ */ new Map();
    this.lastSweepMs = 0;
    this.maxRequests = Math.max(1, Math.floor(options.maxRequests));
    this.windowMs = Math.max(1e3, Math.floor(options.windowMs));
    this.maxBuckets = Math.max(100, Math.floor(options.maxBuckets ?? 5e3));
  }
  sweepExpired(nowMs) {
    if (nowMs - this.lastSweepMs < this.windowMs) return;
    this.lastSweepMs = nowMs;
    const cutoff = nowMs - this.windowMs;
    for (const [key, timestamps] of this.buckets.entries()) {
      const active = timestamps.filter((t) => t > cutoff);
      if (active.length === 0) {
        this.buckets.delete(key);
      } else {
        this.buckets.set(key, active);
      }
    }
  }
  consume(key, nowMs = Date.now()) {
    this.sweepExpired(nowMs);
    const cutoff = nowMs - this.windowMs;
    const existing = this.buckets.get(key) || [];
    const active = existing.filter((t) => t > cutoff);
    this.buckets.delete(key);
    while (this.buckets.size >= this.maxBuckets) {
      const oldestKey = this.buckets.keys().next().value;
      if (oldestKey === void 0) break;
      this.buckets.delete(oldestKey);
    }
    if (active.length >= this.maxRequests) {
      this.buckets.set(key, active);
      const oldest2 = active[0] ?? nowMs;
      const resetAtMs = oldest2 + this.windowMs;
      return {
        allowed: false,
        limit: this.maxRequests,
        remaining: 0,
        resetAtMs,
        retryAfterSec: Math.max(1, Math.ceil((resetAtMs - nowMs) / 1e3))
      };
    }
    active.push(nowMs);
    this.buckets.set(key, active);
    const oldest = active[0] ?? nowMs;
    return {
      allowed: true,
      limit: this.maxRequests,
      remaining: Math.max(0, this.maxRequests - active.length),
      resetAtMs: oldest + this.windowMs,
      retryAfterSec: 0
    };
  }
};
function getClientIp(req) {
  const ip = (req.ip || req.socket?.remoteAddress || "unknown").trim();
  return ip.slice(0, 64) || "unknown";
}
function createRateLimitMiddleware(options) {
  return (req, res, next) => {
    const bucketKey = `${options.name}:${options.keyFn(req)}`;
    const result = options.limiter.consume(bucketKey);
    res.setHeader("X-RateLimit-Limit", String(result.limit));
    res.setHeader("X-RateLimit-Remaining", String(result.remaining));
    res.setHeader("X-RateLimit-Reset", String(Math.ceil(result.resetAtMs / 1e3)));
    res.setHeader("X-RateLimit-Scope", "per-instance");
    if (!result.allowed) {
      res.setHeader("Retry-After", String(result.retryAfterSec));
      res.status(429).json({
        error: "rate-limit-exceeded",
        message: "Too many requests. Please wait a moment and try again.",
        retryAfterSec: result.retryAfterSec
      });
      return;
    }
    next();
  };
}
function securityHeadersMiddleware(req, res, next) {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
  res.setHeader("Permissions-Policy", "camera=(self), microphone=(self), geolocation=()");
  res.setHeader("Cross-Origin-Resource-Policy", "same-origin");
  const isHttps = req.secure || String(req.headers["x-forwarded-proto"] || "").split(",")[0].trim().toLowerCase() === "https";
  if (isHttps) {
    res.setHeader("Strict-Transport-Security", "max-age=31536000; includeSubDomains");
  }
  if (req.path === "/i" || req.path.startsWith("/i/")) {
    res.setHeader("Referrer-Policy", "no-referrer");
    res.setHeader("Cache-Control", "no-store, no-cache, must-revalidate, max-age=0");
    res.setHeader("Pragma", "no-cache");
    res.setHeader("Expires", "0");
    res.setHeader("X-Robots-Tag", "noindex, nofollow");
  } else if (req.path.startsWith("/api/")) {
    res.setHeader("X-Frame-Options", "DENY");
    res.setHeader("X-Robots-Tag", "noindex, nofollow");
    if (req.path === "/api/catalog/stats") {
      res.setHeader("Cache-Control", "public, max-age=60");
    } else {
      res.setHeader("Cache-Control", "no-store, no-cache, must-revalidate, max-age=0");
      res.setHeader("Pragma", "no-cache");
      res.setHeader("Expires", "0");
    }
  }
  next();
}
function parseAllowedOrigins(rawEnv) {
  const out = /* @__PURE__ */ new Set();
  if (!rawEnv) return out;
  for (const part of rawEnv.split(",")) {
    const trimmed = part.trim().replace(/\/$/, "");
    if (!trimmed || trimmed === "*") continue;
    try {
      const url = new URL(trimmed);
      if (url.protocol === "https:" || url.protocol === "http:") {
        out.add(url.origin.toLowerCase());
      }
    } catch {
    }
  }
  return out;
}
function getRequestHost(req) {
  const forwardedHost = String(req.headers["x-forwarded-host"] || "").split(",")[0].trim().toLowerCase();
  const host = forwardedHost || String(req.headers.host || "").trim().toLowerCase();
  return host || null;
}
function createApiCorsMiddleware(allowedOrigins = /* @__PURE__ */ new Set()) {
  return (req, res, next) => {
    const originHeader = typeof req.headers.origin === "string" ? req.headers.origin.trim() : "";
    if (!originHeader) {
      next();
      return;
    }
    let originNormalized;
    let originHost;
    try {
      const parsed = new URL(originHeader);
      if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
        res.status(403).json({ error: "forbidden-origin", message: "Origin is not permitted." });
        return;
      }
      originNormalized = parsed.origin.toLowerCase();
      originHost = parsed.host.toLowerCase();
    } catch {
      res.status(403).json({ error: "forbidden-origin", message: "Malformed origin header." });
      return;
    }
    const requestHost = getRequestHost(req);
    const isSameHost = Boolean(requestHost && originHost === requestHost);
    const isExplicitlyAllowed = allowedOrigins.has(originNormalized);
    if (!isSameHost && !isExplicitlyAllowed) {
      if (req.method === "OPTIONS") {
        res.status(403).json({ error: "forbidden-origin", message: "Cross-origin request denied." });
        return;
      }
      res.status(403).json({ error: "forbidden-origin", message: "Cross-origin request denied." });
      return;
    }
    res.setHeader("Access-Control-Allow-Origin", originNormalized);
    res.setHeader("Vary", "Origin");
    res.setHeader("Access-Control-Allow-Credentials", "true");
    res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
    res.setHeader("Access-Control-Allow-Headers", "Authorization, Content-Type");
    res.setHeader("Access-Control-Max-Age", "600");
    if (req.method === "OPTIONS") {
      res.status(204).end();
      return;
    }
    next();
  };
}
function sanitizeLogRoute(rawPath) {
  const withoutQuery = rawPath.split("?")[0] || "/";
  return withoutQuery.slice(0, 120);
}
function apiNotFoundHandler(req, res) {
  res.status(404).json({
    error: "not-found",
    message: `API endpoint not found.`,
    path: sanitizeLogRoute(req.path)
  });
}
function sanitizedErrorHandler(err, req, res, next) {
  if (res.headersSent) {
    next(err);
    return;
  }
  const errObj = err;
  if (errObj?.type === "entity.parse.failed" || err instanceof SyntaxError) {
    console.warn("API malformed JSON:", req.method, sanitizeLogRoute(req.path));
    res.status(400).json({
      error: "invalid-json",
      message: "Malformed JSON request body."
    });
    return;
  }
  if (errObj?.type === "entity.too.large" || errObj?.status === 413) {
    console.warn("API payload too large:", req.method, sanitizeLogRoute(req.path));
    res.status(413).json({
      error: "payload-too-large",
      message: "Request payload exceeds the allowed size limit."
    });
    return;
  }
  const status = typeof errObj?.status === "number" && errObj.status >= 400 && errObj.status < 600 ? errObj.status : typeof errObj?.statusCode === "number" && errObj.statusCode >= 400 && errObj.statusCode < 600 ? errObj.statusCode : 500;
  const safeCode = typeof errObj?.code === "string" && /^[a-zA-Z0-9_-]{1,40}$/.test(errObj.code) ? errObj.code : "internal";
  console.error("API error:", req.method, sanitizeLogRoute(req.path), status, safeCode);
  res.status(status).json({
    error: status >= 500 ? "internal" : "request-failed",
    message: status >= 500 ? "An unexpected server error occurred." : "The request could not be processed."
  });
}

// server/auth.ts
function getPlatformOwnerConfig(env = process.env) {
  const uid = typeof env.PLATFORM_OWNER_UID === "string" ? env.PLATFORM_OWNER_UID.trim() : "";
  const email = typeof env.PLATFORM_OWNER_EMAIL === "string" ? env.PLATFORM_OWNER_EMAIL.trim().toLowerCase() : "";
  if (!uid || !email) {
    return null;
  }
  return { uid, email };
}
function isStrictPlatformOwnerMatch(identity, config) {
  if (!identity || !config) return false;
  if (identity.emailVerified !== true) return false;
  const cleanConfigUid = typeof config.uid === "string" ? config.uid.trim() : "";
  const cleanConfigEmail = typeof config.email === "string" ? config.email.trim().toLowerCase() : "";
  if (!cleanConfigUid || !cleanConfigEmail) return false;
  const email = typeof identity.email === "string" ? identity.email.trim().toLowerCase() : "";
  return identity.uid === cleanConfigUid && Boolean(email) && email === cleanConfigEmail;
}
function makeAuthError(status, code, message) {
  const err = new Error(message);
  err.status = status;
  err.code = code;
  return err;
}
var SAFE_ID_REGEX = /^[a-zA-Z0-9_-]{1,128}$/;
function isValidFirebaseId(value) {
  return typeof value === "string" && SAFE_ID_REGEX.test(value);
}
var SUPPORTED_SIGN_IN_PROVIDERS = /* @__PURE__ */ new Set([
  "google.com",
  "password"
]);
var GOOGLE_CERTS_URL = "https://www.googleapis.com/robot/v1/metadata/x509/securetoken@system.gserviceaccount.com";
var CLOCK_SKEW_TOLERANCE_SEC = 30;
var MIN_CERT_TTL_MS = 6e4;
var MAX_CERT_TTL_MS = 6 * 60 * 60 * 1e3;
var UNKNOWN_KID_REFRESH_COOLDOWN_MS = 3e4;
var FIRESTORE_REST_TIMEOUT_MS = 4e3;
var MEMBERSHIP_CACHE_TTL_MS = 15e3;
var CachedGoogleCertProvider = class {
  constructor(options) {
    this.certs = {};
    this.expiresAtMs = 0;
    this.lastFetchMs = 0;
    this.fetchImpl = options?.fetchImpl ?? fetch;
    this.certsUrl = options?.certsUrl ?? GOOGLE_CERTS_URL;
    this.nowMsFn = options?.nowMsFn ?? (() => Date.now());
  }
  async getCerts(forceRefresh = false) {
    const nowMs = this.nowMsFn();
    const hasValidCache = Object.keys(this.certs).length > 0 && nowMs < this.expiresAtMs;
    if (hasValidCache && !forceRefresh) {
      return this.certs;
    }
    if (forceRefresh && Object.keys(this.certs).length > 0 && nowMs - this.lastFetchMs < UNKNOWN_KID_REFRESH_COOLDOWN_MS) {
      return this.certs;
    }
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), FIRESTORE_REST_TIMEOUT_MS);
    try {
      const res = await this.fetchImpl(this.certsUrl, {
        method: "GET",
        signal: controller.signal
      });
      if (!res.ok) {
        throw makeAuthError(503, "auth-certs-unavailable", "Authentication verification service is temporarily unavailable.");
      }
      const data = await res.json();
      if (!data || typeof data !== "object" || Array.isArray(data)) {
        throw makeAuthError(503, "auth-certs-invalid", "Authentication verification certificates could not be loaded.");
      }
      const parsed = {};
      for (const [kid, pem] of Object.entries(data)) {
        if (typeof kid === "string" && kid.length > 0 && typeof pem === "string" && pem.includes("BEGIN CERTIFICATE")) {
          parsed[kid] = pem;
        }
      }
      if (Object.keys(parsed).length === 0) {
        throw makeAuthError(503, "auth-certs-empty", "No valid authentication certificates available.");
      }
      const cacheControl = res.headers.get("cache-control") || "";
      const maxAgeMatch = cacheControl.match(/max-age=(\d+)/i);
      const rawTtlMs = maxAgeMatch ? Number(maxAgeMatch[1]) * 1e3 : 36e5;
      const ttlMs = Math.min(MAX_CERT_TTL_MS, Math.max(MIN_CERT_TTL_MS, rawTtlMs));
      this.certs = parsed;
      this.lastFetchMs = nowMs;
      this.expiresAtMs = nowMs + ttlMs;
      return this.certs;
    } catch (err) {
      if (err?.status) throw err;
      throw makeAuthError(503, "auth-certs-unavailable", "Authentication verification service is temporarily unavailable.");
    } finally {
      clearTimeout(timeout);
    }
  }
};
function decodeBase64UrlSegment(segment) {
  if (!/^[A-Za-z0-9_-]+$/.test(segment)) {
    throw makeAuthError(401, "invalid-token", "Malformed authentication token.");
  }
  return Buffer.from(segment, "base64url");
}
function parseJsonObjectSegment(segment) {
  try {
    const raw = decodeBase64UrlSegment(segment).toString("utf8");
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new Error("Not a JSON object");
    }
    return parsed;
  } catch {
    throw makeAuthError(401, "invalid-token", "Malformed authentication token.");
  }
}
function extractBearerToken(authorizationHeader) {
  if (typeof authorizationHeader !== "string") {
    throw makeAuthError(401, "missing-token", "Authentication token is required.");
  }
  const match = authorizationHeader.match(/^Bearer\s+(\S+)$/i);
  if (!match || !match[1]) {
    throw makeAuthError(401, "malformed-auth-header", "Authorization header must use Bearer token format.");
  }
  const token = match[1].trim();
  if (token.length < 20 || token.length > 8192) {
    throw makeAuthError(401, "invalid-token", "Invalid authentication token.");
  }
  return token;
}
async function verifyFirebaseIdToken(token, options) {
  const { projectId, certProvider } = options;
  if (!projectId || !isValidFirebaseId(projectId)) {
    throw makeAuthError(500, "auth-misconfigured", "Authentication project is not configured.");
  }
  const nowSec = (options.nowSecFn ?? (() => Math.floor(Date.now() / 1e3)))();
  const requireEmailVerified = options.requireEmailVerified ?? true;
  const parts = token.split(".");
  if (parts.length !== 3 || !parts[0] || !parts[1] || !parts[2]) {
    throw makeAuthError(401, "invalid-token", "Malformed authentication token.");
  }
  const header = parseJsonObjectSegment(parts[0]);
  const payload = parseJsonObjectSegment(parts[1]);
  if (header.alg !== "RS256") {
    throw makeAuthError(401, "invalid-token-alg", "Unsupported authentication token algorithm.");
  }
  if (typeof header.kid !== "string" || header.kid.length === 0 || header.kid.length > 128) {
    throw makeAuthError(401, "invalid-token-kid", "Authentication token key identifier is missing.");
  }
  let certs = await certProvider.getCerts(false);
  let pem = certs[header.kid];
  if (!pem) {
    certs = await certProvider.getCerts(true);
    pem = certs[header.kid];
  }
  if (!pem) {
    throw makeAuthError(401, "unknown-token-key", "Authentication token signing key is not trusted.");
  }
  let signatureValid = false;
  try {
    const signingInput = `${parts[0]}.${parts[1]}`;
    const signature = decodeBase64UrlSegment(parts[2]);
    const verifier = crypto.createVerify("RSA-SHA256");
    verifier.update(signingInput);
    verifier.end();
    signatureValid = verifier.verify(pem, signature);
  } catch {
    throw makeAuthError(401, "invalid-signature", "Authentication token signature verification failed.");
  }
  if (!signatureValid) {
    throw makeAuthError(401, "invalid-signature", "Authentication token signature verification failed.");
  }
  const expectedIssuer = `https://securetoken.google.com/${projectId}`;
  if (payload.iss !== expectedIssuer) {
    throw makeAuthError(401, "invalid-issuer", "Authentication token issuer does not match project.");
  }
  if (payload.aud !== projectId) {
    throw makeAuthError(401, "invalid-audience", "Authentication token audience does not match project.");
  }
  const exp = payload.exp;
  const iat = payload.iat;
  const authTime = payload.auth_time;
  if (typeof exp !== "number" || !Number.isFinite(exp) || exp <= nowSec) {
    throw makeAuthError(401, "token-expired", "Authentication token has expired. Please sign in again.");
  }
  if (typeof iat !== "number" || !Number.isFinite(iat) || iat > nowSec + CLOCK_SKEW_TOLERANCE_SEC) {
    throw makeAuthError(401, "invalid-iat", "Authentication token issued-at timestamp is invalid.");
  }
  if (typeof authTime !== "number" || !Number.isFinite(authTime) || authTime > nowSec + CLOCK_SKEW_TOLERANCE_SEC) {
    throw makeAuthError(401, "invalid-auth-time", "Authentication token auth_time claim is invalid.");
  }
  const sub = payload.sub;
  if (!isValidFirebaseId(sub)) {
    throw makeAuthError(401, "invalid-subject", "Authentication token subject is missing or invalid.");
  }
  const emailVerified = payload.email_verified === true;
  if (requireEmailVerified && !emailVerified) {
    throw makeAuthError(
      403,
      "email-not-verified",
      "Email verification is required before accessing this resource."
    );
  }
  const firebaseClaim = payload.firebase;
  const signInProvider = typeof firebaseClaim?.sign_in_provider === "string" ? firebaseClaim.sign_in_provider : null;
  if (signInProvider !== null && !SUPPORTED_SIGN_IN_PROVIDERS.has(signInProvider)) {
    throw makeAuthError(
      403,
      "unsupported-sign-in-provider",
      "This sign-in method is not permitted. Please sign in with a verified Google or email/password account."
    );
  }
  return {
    uid: sub,
    email: typeof payload.email === "string" ? payload.email : "",
    emailVerified,
    authTimeSec: authTime,
    issuedAtSec: iat,
    expiresAtSec: exp,
    signInProvider,
    rawToken: token
  };
}
function readFirestoreString(fields, key) {
  const entry = fields[key];
  return typeof entry?.stringValue === "string" ? entry.stringValue : null;
}
var FirestoreRestMembershipResolver = class {
  constructor(options) {
    this.membershipCache = new BoundedLruCache(1e3);
    this.adminCache = new BoundedLruCache(500);
    this.projectId = options.projectId;
    this.databaseId = options.databaseId;
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.getPlatformOwnerCfg = options.getPlatformOwnerConfigFn ?? (() => getPlatformOwnerConfig());
  }
  buildDocumentUrl(collection, docId) {
    return `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(
      this.projectId
    )}/databases/${encodeURIComponent(this.databaseId)}/documents/${collection}/${encodeURIComponent(
      docId
    )}`;
  }
  async getMembership(identity, pharmacyId, options) {
    if (!isValidFirebaseId(pharmacyId) || !isValidFirebaseId(identity.uid)) {
      return null;
    }
    const cacheKey = `${identity.uid}:${pharmacyId}`;
    if (!options?.bypassCache) {
      const cached = this.membershipCache.get(cacheKey);
      if (cached !== void 0) return cached;
    }
    const docId = `${pharmacyId}_${identity.uid}`;
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), FIRESTORE_REST_TIMEOUT_MS);
    try {
      const res = await this.fetchImpl(this.buildDocumentUrl("memberships", docId), {
        method: "GET",
        headers: {
          Authorization: `Bearer ${identity.rawToken}`
        },
        signal: controller.signal
      });
      if (res.status === 404 || res.status === 403) {
        if (!options?.bypassCache) {
          this.membershipCache.set(cacheKey, null, 5e3);
        }
        return null;
      }
      if (res.status === 401) {
        throw makeAuthError(401, "invalid-token", "Authentication token rejected by authorization service.");
      }
      if (!res.ok) {
        throw makeAuthError(503, "membership-check-unavailable", "Unable to verify pharmacy membership right now.");
      }
      const json = await res.json();
      const fields = json?.fields;
      if (!fields || typeof fields !== "object") return null;
      const docPharmacyId = readFirestoreString(fields, "pharmacyId");
      const docUid = readFirestoreString(fields, "uid");
      const docStatus = readFirestoreString(fields, "status");
      const docRole = readFirestoreString(fields, "role");
      if (docPharmacyId !== pharmacyId || docUid !== identity.uid) {
        return null;
      }
      if (docRole !== "owner") {
        return null;
      }
      const membership = {
        pharmacyId: docPharmacyId,
        uid: docUid,
        role: docRole,
        status: docStatus || "inactive",
        allowedBranchIds: null
      };
      if (!options?.bypassCache && membership.status === "active") {
        this.membershipCache.set(cacheKey, membership, MEMBERSHIP_CACHE_TTL_MS);
      }
      return membership;
    } catch (err) {
      if (err?.status) throw err;
      throw makeAuthError(503, "membership-check-unavailable", "Unable to verify pharmacy membership right now.");
    } finally {
      clearTimeout(timeout);
    }
  }
  async isPlatformAdmin(identity, options) {
    if (!isValidFirebaseId(identity.uid)) return false;
    const ownerCfg = this.getPlatformOwnerCfg();
    if (!isStrictPlatformOwnerMatch(identity, ownerCfg)) {
      return false;
    }
    if (!options?.bypassCache) {
      const cached = this.adminCache.get(identity.uid);
      if (cached !== void 0) return cached;
    }
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), FIRESTORE_REST_TIMEOUT_MS);
    try {
      const res = await this.fetchImpl(this.buildDocumentUrl("admins", identity.uid), {
        method: "GET",
        headers: {
          Authorization: `Bearer ${identity.rawToken}`
        },
        signal: controller.signal
      });
      if (res.status === 404 || res.status === 403) {
        if (!options?.bypassCache) {
          this.adminCache.set(identity.uid, false, 1e4);
        }
        return false;
      }
      if (res.status === 401) {
        throw makeAuthError(401, "invalid-token", "Authentication token rejected by authorization service.");
      }
      if (!res.ok) {
        throw makeAuthError(503, "admin-check-unavailable", "Unable to verify administrator access right now.");
      }
      const json = await res.json();
      const fields = json?.fields;
      if (!fields || typeof fields !== "object") {
        return false;
      }
      const docUid = readFirestoreString(fields, "uid");
      const docEmail = readFirestoreString(fields, "email")?.trim().toLowerCase() ?? "";
      const docRole = readFirestoreString(fields, "role");
      const isValidAdminDoc = (!docUid || docUid === ownerCfg.uid) && docEmail === ownerCfg.email.trim().toLowerCase() && docRole === "SUPER_ADMIN";
      if (!options?.bypassCache) {
        this.adminCache.set(identity.uid, isValidAdminDoc, MEMBERSHIP_CACHE_TTL_MS);
      }
      return isValidAdminDoc;
    } catch (err) {
      if (err?.status) throw err;
      throw makeAuthError(503, "admin-check-unavailable", "Unable to verify administrator access right now.");
    } finally {
      clearTimeout(timeout);
    }
  }
};
function extractValidatedPharmacyId(req) {
  const fromQuery = typeof req.query.pharmacyId === "string" ? req.query.pharmacyId.trim() : "";
  const fromBody = req.body && typeof req.body === "object" && typeof req.body.pharmacyId === "string" ? req.body.pharmacyId.trim() : "";
  if (fromQuery && fromBody && fromQuery !== fromBody) {
    throw makeAuthError(400, "pharmacy-id-mismatch", "Conflicting pharmacy identifiers in request.");
  }
  const candidate = fromBody || fromQuery;
  if (!candidate) return null;
  if (!isValidFirebaseId(candidate)) {
    throw makeAuthError(400, "invalid-pharmacy-id", "Invalid pharmacy identifier format.");
  }
  return candidate;
}
function createAuthMiddleware(options) {
  const sendAuthError = (res, err) => {
    const authErr = err;
    const status = typeof authErr?.status === "number" ? authErr.status : 401;
    const code = typeof authErr?.code === "string" ? authErr.code : "unauthenticated";
    const message = status >= 500 ? authErr.message || "Authentication verification failed." : authErr.message || "Authentication required.";
    res.status(status).json({ error: code, message });
  };
  const requireAuth = async (req, res, next) => {
    try {
      const token = extractBearerToken(req.headers.authorization);
      const identity = await verifyFirebaseIdToken(token, {
        projectId: options.projectId,
        certProvider: options.certProvider,
        nowSecFn: options.nowSecFn,
        requireEmailVerified: true
      });
      req.authContext = {
        identity,
        membership: null,
        pharmacyId: null,
        isPlatformAdmin: false
      };
      next();
    } catch (err) {
      sendAuthError(res, err);
    }
  };
  const requirePharmacyAccess = (accessOpts) => {
    return async (req, res, next) => {
      try {
        const ctx = req.authContext;
        if (!ctx) {
          throw makeAuthError(401, "unauthenticated", "Authentication required.");
        }
        const pharmacyId = extractValidatedPharmacyId(req);
        if (!pharmacyId) {
          if (accessOpts.optionalPharmacy) {
            next();
            return;
          }
          throw makeAuthError(400, "pharmacy-id-required", "A valid pharmacyId is required.");
        }
        const membership = await options.membershipResolver.getMembership(ctx.identity, pharmacyId, {
          bypassCache: accessOpts.bypassCache
        });
        const hasActiveMember = Boolean(
          membership && membership.pharmacyId === pharmacyId && membership.uid === ctx.identity.uid && membership.status === "active"
        );
        const roleAllowed = hasActiveMember && (!accessOpts.allowedRoles || accessOpts.allowedRoles.includes(membership.role));
        if (roleAllowed) {
          ctx.membership = membership;
          ctx.pharmacyId = pharmacyId;
          next();
          return;
        }
        if (accessOpts.allowPlatformAdmin) {
          const isAdmin = await options.membershipResolver.isPlatformAdmin(ctx.identity, {
            bypassCache: accessOpts.bypassCache
          });
          if (isAdmin) {
            ctx.isPlatformAdmin = true;
            ctx.pharmacyId = pharmacyId;
            next();
            return;
          }
        }
        if (!membership) {
          throw makeAuthError(403, "not-a-member", "You do not have access to this pharmacy.");
        }
        if (membership.status !== "active") {
          throw makeAuthError(403, "membership-inactive", "Your pharmacy membership is not active.");
        }
        throw makeAuthError(403, "insufficient-role", "Your role does not permit this action.");
      } catch (err) {
        sendAuthError(res, err);
      }
    };
  };
  return {
    requireAuth,
    requirePharmacyMember: requirePharmacyAccess({
      allowedRoles: ["owner"],
      allowPlatformAdmin: true
    }),
    requireOptionalPharmacyMember: requirePharmacyAccess({
      allowedRoles: ["owner"],
      allowPlatformAdmin: true,
      optionalPharmacy: true
    }),
    requirePharmacyOwnerOrAdmin: (bypassCache = false) => requirePharmacyAccess({
      allowedRoles: ["owner"],
      allowPlatformAdmin: true,
      bypassCache
    })
  };
}

// server/app.ts
var PLACEHOLDER_VALUE_RE = /^(?:remixed-|your[_-]|my[_-]|replace[_-]|placeholder|example|changeme|todo)/i;
function loadFirebaseRuntimeConfig(env = process.env) {
  const cfgPath = path3.resolve(process.cwd(), "firebase-applet-config.json");
  const raw = JSON.parse(fs3.readFileSync(cfgPath, "utf8"));
  const fileProjectId = typeof raw.projectId === "string" ? raw.projectId.trim() : "";
  const fileDatabaseId = typeof raw.firestoreDatabaseId === "string" ? raw.firestoreDatabaseId.trim() : "";
  const envProjectId = typeof env.FIREBASE_PROJECT_ID === "string" ? env.FIREBASE_PROJECT_ID.trim() : "";
  const envDatabaseId = typeof env.FIRESTORE_DATABASE_ID === "string" ? env.FIRESTORE_DATABASE_ID.trim() : "";
  const isEmulator = Boolean(
    env.FIRESTORE_EMULATOR_HOST?.trim() || env.FIREBASE_AUTH_EMULATOR_HOST?.trim() || env.FIREBASE_STORAGE_EMULATOR_HOST?.trim()
  );
  const isDemoEmulatorOverride = isEmulator && /^demo-[a-z0-9-]+$/.test(envProjectId);
  if (!fileProjectId && !envProjectId) {
    throw new Error("Firebase projectId is not configured.");
  }
  if (!fileDatabaseId && !envDatabaseId) {
    throw new Error("Firebase firestoreDatabaseId is not configured.");
  }
  if (fileProjectId && envProjectId && fileProjectId !== envProjectId && !isDemoEmulatorOverride) {
    throw new Error(
      `Firebase projectId mismatch: FIREBASE_PROJECT_ID ("${envProjectId}") does not match firebase-applet-config.json ("${fileProjectId}").`
    );
  }
  if (fileDatabaseId && envDatabaseId && fileDatabaseId !== envDatabaseId) {
    throw new Error(
      `Firebase firestoreDatabaseId mismatch: FIRESTORE_DATABASE_ID ("${envDatabaseId}") does not match firebase-applet-config.json ("${fileDatabaseId}").`
    );
  }
  const projectId = isDemoEmulatorOverride ? envProjectId : fileProjectId || envProjectId;
  const firestoreDatabaseId = fileDatabaseId || envDatabaseId;
  if (PLACEHOLDER_VALUE_RE.test(projectId) || !/^[a-z][a-z0-9-]{4,29}$/.test(projectId)) {
    throw new Error(`Invalid or placeholder Firebase projectId ("${projectId}").`);
  }
  if (PLACEHOLDER_VALUE_RE.test(firestoreDatabaseId) || firestoreDatabaseId !== "(default)" && !/^[a-z][a-z0-9-]{2,62}$/.test(firestoreDatabaseId)) {
    throw new Error(`Invalid or placeholder Firestore database ID ("${firestoreDatabaseId}").`);
  }
  return { projectId, firestoreDatabaseId };
}
var BARCODE_CACHE_MAX_ENTRIES = 2e3;
var BARCODE_FOUND_TTL_MS = 30 * 864e5;
var BARCODE_NOT_FOUND_TTL_MS = 10 * 6e4;
function getGeminiClient2() {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    throw new Error("API_KEY_MISSING");
  }
  return new GoogleGenAI2({
    apiKey,
    httpOptions: {
      headers: {
        "User-Agent": "aistudio-build"
      }
    }
  });
}
function getUidOrIpKey(req) {
  return req.authContext?.identity.uid || `ip:${getClientIp(req)}`;
}
function createApp(deps = {}) {
  const runtimeCfg = deps.projectId && deps.databaseId ? { projectId: deps.projectId, firestoreDatabaseId: deps.databaseId } : loadFirebaseRuntimeConfig();
  const certProvider = deps.certProvider ?? new CachedGoogleCertProvider();
  const membershipResolver = deps.membershipResolver ?? new FirestoreRestMembershipResolver({
    projectId: runtimeCfg.projectId,
    databaseId: runtimeCfg.firestoreDatabaseId
  });
  const aiControls = deps.aiControls ?? aiControlsManager;
  const allowedOrigins = deps.allowedOrigins ?? parseAllowedOrigins(process.env.ALLOWED_ORIGINS);
  const nowMsFn = deps.nowMsFn ?? (() => Date.now());
  const barcodeCache = new BoundedLruCache(
    deps.barcodeCacheMaxEntries ?? BARCODE_CACHE_MAX_ENTRIES
  );
  const catalogLoader = deps.catalogLoader ?? (() => medicineReferenceIndex.loadFromGzipCsv(getDefaultDatasetPath()));
  const catalogService = deps.catalogService ?? medicineReferenceIndex;
  const aiRunners = {
    identifyFromPhoto: deps.aiRunners?.identifyFromPhoto ?? runPhotoOcrExtraction,
    catalogueAssist: deps.aiRunners?.catalogueAssist ?? runCatalogueAssist,
    transcribeSearch: deps.aiRunners?.transcribeSearch ?? runVoiceSearchTranscription,
    insights: deps.aiRunners?.insights ?? runAiBusinessInsights
  };
  const scale = (n) => Math.max(1, Math.round(n * (deps.rateLimitScale ?? 1)));
  const limiters = {
    publicStatsIp: createRateLimitMiddleware({
      name: "stats-ip",
      limiter: new SlidingWindowRateLimiter({ maxRequests: scale(60), windowMs: 6e4 }),
      keyFn: getClientIp
    }),
    catalogSearchIp: createRateLimitMiddleware({
      name: "cat-search-ip",
      limiter: new SlidingWindowRateLimiter({ maxRequests: scale(120), windowMs: 6e4 }),
      keyFn: getClientIp
    }),
    catalogSearchUid: createRateLimitMiddleware({
      name: "cat-search-uid",
      limiter: new SlidingWindowRateLimiter({ maxRequests: scale(60), windowMs: 6e4 }),
      keyFn: getUidOrIpKey
    }),
    catalogMatchIp: createRateLimitMiddleware({
      name: "cat-match-ip",
      limiter: new SlidingWindowRateLimiter({ maxRequests: scale(90), windowMs: 6e4 }),
      keyFn: getClientIp
    }),
    catalogMatchUid: createRateLimitMiddleware({
      name: "cat-match-uid",
      limiter: new SlidingWindowRateLimiter({ maxRequests: scale(45), windowMs: 6e4 }),
      keyFn: getUidOrIpKey
    }),
    barcodeIp: createRateLimitMiddleware({
      name: "barcode-ip",
      limiter: new SlidingWindowRateLimiter({ maxRequests: scale(40), windowMs: 6e4 }),
      keyFn: getClientIp
    }),
    barcodeUid: createRateLimitMiddleware({
      name: "barcode-uid",
      limiter: new SlidingWindowRateLimiter({ maxRequests: scale(20), windowMs: 6e4 }),
      keyFn: getUidOrIpKey
    }),
    authCheckIp: createRateLimitMiddleware({
      name: "auth-ip",
      limiter: new SlidingWindowRateLimiter({ maxRequests: scale(180), windowMs: 6e4 }),
      keyFn: getClientIp
    }),
    photoOcrUid: createRateLimitMiddleware({
      name: "ocr-uid",
      limiter: new SlidingWindowRateLimiter({ maxRequests: scale(10), windowMs: 6e4 }),
      keyFn: getUidOrIpKey
    }),
    catalogueAssistUid: createRateLimitMiddleware({
      name: "cat-assist-uid",
      limiter: new SlidingWindowRateLimiter({ maxRequests: scale(15), windowMs: 6e4 }),
      keyFn: getUidOrIpKey
    }),
    voiceTranscribeUid: createRateLimitMiddleware({
      name: "voice-uid",
      limiter: new SlidingWindowRateLimiter({ maxRequests: scale(10), windowMs: 6e4 }),
      keyFn: getUidOrIpKey
    }),
    insightsUid: createRateLimitMiddleware({
      name: "insights-uid",
      limiter: new SlidingWindowRateLimiter({ maxRequests: scale(8), windowMs: 6e4 }),
      keyFn: getUidOrIpKey
    }),
    aiUsageUid: createRateLimitMiddleware({
      name: "ai-usage-uid",
      limiter: new SlidingWindowRateLimiter({ maxRequests: scale(30), windowMs: 6e4 }),
      keyFn: getUidOrIpKey
    }),
    aiControlsUid: createRateLimitMiddleware({
      name: "ai-controls-uid",
      limiter: new SlidingWindowRateLimiter({ maxRequests: scale(15), windowMs: 6e4 }),
      keyFn: getUidOrIpKey
    })
  };
  const authMw = createAuthMiddleware({
    projectId: runtimeCfg.projectId,
    certProvider,
    membershipResolver,
    nowSecFn: deps.nowSecFn
  });
  const defaultExternalBarcodeLookup = async (cleanBarcode, opts) => {
    const now = nowMsFn();
    const cached = barcodeCache.get(cleanBarcode, now);
    if (cached) {
      if (cached.notFound) return { found: false, notFound: true };
      return { found: true, ...cached.payload };
    }
    const fetchJsonWithTimeout = async (url, headers, ms = 3500) => {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), ms);
      try {
        const res = await fetch(url, { headers, signal: controller.signal });
        if (!res.ok) return null;
        return await res.json();
      } catch {
        return null;
      } finally {
        clearTimeout(timeout);
      }
    };
    const ndcVariants = /* @__PURE__ */ new Set([cleanBarcode]);
    const digitsOnly = cleanBarcode.replace(/\D/g, "");
    if (digitsOnly.length === 10) {
      ndcVariants.add(`${digitsOnly.slice(0, 4)}-${digitsOnly.slice(4, 8)}-${digitsOnly.slice(8)}`);
      ndcVariants.add(`${digitsOnly.slice(0, 5)}-${digitsOnly.slice(5, 8)}-${digitsOnly.slice(8)}`);
      ndcVariants.add(`${digitsOnly.slice(0, 5)}-${digitsOnly.slice(5, 9)}-${digitsOnly.slice(9)}`);
    } else if (digitsOnly.length === 11) {
      ndcVariants.add(`${digitsOnly.slice(0, 5)}-${digitsOnly.slice(5, 9)}-${digitsOnly.slice(9)}`);
    } else if (digitsOnly.length === 12 || digitsOnly.length === 13) {
      const inner10 = digitsOnly.length === 12 ? digitsOnly.slice(1, 11) : digitsOnly.slice(2, 12);
      ndcVariants.add(`${inner10.slice(0, 4)}-${inner10.slice(4, 8)}-${inner10.slice(8)}`);
      ndcVariants.add(`${inner10.slice(0, 5)}-${inner10.slice(5, 8)}-${inner10.slice(8)}`);
      ndcVariants.add(`${inner10.slice(0, 5)}-${inner10.slice(5, 9)}-${inner10.slice(9)}`);
    }
    const ndcSearchExpr = Array.from(ndcVariants).map((v) => `packaging.package_ndc:"${v}"+product_ndc:"${v}"`).join("+");
    const uaHeader = { "User-Agent": "MedicalZen/1.0 (https://medicalzen.in)" };
    const [fdaData, opfData, obfData, offData, upcData] = await Promise.all([
      digitsOnly.length >= 10 ? fetchJsonWithTimeout(
        `https://api.fda.gov/drug/ndc.json?search=${encodeURIComponent(ndcSearchExpr).replace(/%2B/g, "+")}&limit=1`,
        {},
        3500
      ) : Promise.resolve(null),
      fetchJsonWithTimeout(
        `https://world.openproductsfacts.org/api/v2/product/${encodeURIComponent(cleanBarcode)}.json`,
        uaHeader,
        3500
      ),
      fetchJsonWithTimeout(
        `https://world.openbeautyfacts.org/api/v2/product/${encodeURIComponent(cleanBarcode)}.json`,
        uaHeader,
        3500
      ),
      fetchJsonWithTimeout(
        `https://world.openfoodfacts.org/api/v2/product/${encodeURIComponent(cleanBarcode)}.json`,
        uaHeader,
        3500
      ),
      fetchJsonWithTimeout(
        `https://api.upcitemdb.com/prod/trial/lookup?upc=${encodeURIComponent(cleanBarcode)}`,
        { "User-Agent": "MedicalZen/1.0", Accept: "application/json" },
        3500
      )
    ]);
    const fdaHit = fdaData?.results?.[0];
    if (fdaHit) {
      const activeIngs = Array.isArray(fdaHit.active_ingredients) ? fdaHit.active_ingredients.map((i) => `${i.name}${i.strength ? ` (${i.strength})` : ""}`).join(", ") : null;
      const payload = {
        source: "openfda_ndc",
        brandName: fdaHit.brand_name || fdaHit.nonproprietary_name || null,
        name: fdaHit.brand_name || null,
        genericSalt: fdaHit.generic_name || activeIngs || null,
        strength: fdaHit.active_ingredients?.[0]?.strength || null,
        dosageForm: fdaHit.dosage_form ? String(fdaHit.dosage_form).toLowerCase() : null,
        manufacturer: fdaHit.labeler_name || null,
        brand: fdaHit.labeler_name || null,
        packSize: fdaHit.packaging?.[0]?.description || null,
        quantity: fdaHit.packaging?.[0]?.description || null,
        category: fdaHit.pharm_class?.[0] || fdaHit.product_type || null,
        imageUrl: null,
        attribution: "Data from openFDA Drug NDC Directory"
      };
      barcodeCache.set(cleanBarcode, { source: "openfda_ndc", payload, notFound: false, fetchedAt: now }, BARCODE_FOUND_TTL_MS, now);
      return { found: true, ...payload };
    }
    if (opfData?.status === 1 && opfData.product && (opfData.product.product_name || opfData.product.generic_name)) {
      const payload = {
        source: "open_products_facts",
        brandName: opfData.product.product_name || opfData.product.generic_name || null,
        name: opfData.product.product_name || null,
        genericSalt: opfData.product.generic_name || opfData.product.ingredients_text || null,
        strength: null,
        dosageForm: null,
        manufacturer: opfData.product.brands || null,
        brand: opfData.product.brands || null,
        packSize: opfData.product.quantity || null,
        quantity: opfData.product.quantity || null,
        category: opfData.product.categories_tags?.[0]?.replace(/^en:/, "") || null,
        imageUrl: opfData.product.image_url || null,
        attribution: "Data from Open Products Facts (ODbL)"
      };
      barcodeCache.set(cleanBarcode, { source: "open_products_facts", payload, notFound: false, fetchedAt: now }, BARCODE_FOUND_TTL_MS, now);
      return { found: true, ...payload };
    }
    if (obfData?.status === 1 && obfData.product?.product_name) {
      const payload = {
        source: "open_beauty_facts",
        brandName: obfData.product.product_name || null,
        name: obfData.product.product_name || null,
        genericSalt: obfData.product.generic_name || obfData.product.ingredients_text || null,
        strength: null,
        dosageForm: null,
        manufacturer: obfData.product.brands || null,
        brand: obfData.product.brands || null,
        packSize: obfData.product.quantity || null,
        quantity: obfData.product.quantity || null,
        category: "Topical / Personal Care",
        imageUrl: obfData.product.image_url || null,
        attribution: "Data from Open Beauty Facts (ODbL)"
      };
      barcodeCache.set(cleanBarcode, { source: "open_beauty_facts", payload, notFound: false, fetchedAt: now }, BARCODE_FOUND_TTL_MS, now);
      return { found: true, ...payload };
    }
    if (offData?.status === 1 && offData.product?.product_name) {
      const payload = {
        source: "open_food_facts",
        brandName: offData.product.product_name || null,
        name: offData.product.product_name || null,
        genericSalt: offData.product.generic_name || null,
        strength: null,
        dosageForm: null,
        manufacturer: offData.product.brands || null,
        brand: offData.product.brands || null,
        packSize: offData.product.quantity || null,
        quantity: offData.product.quantity || null,
        category: null,
        imageUrl: offData.product.image_url || null,
        attribution: "Data from Open Food Facts (ODbL)"
      };
      barcodeCache.set(cleanBarcode, { source: "open_food_facts", payload, notFound: false, fetchedAt: now }, BARCODE_FOUND_TTL_MS, now);
      return { found: true, ...payload };
    }
    const upcItem = upcData?.items?.[0];
    if (upcItem?.title) {
      const payload = {
        source: "upcitemdb",
        brandName: upcItem.title || null,
        name: upcItem.title || null,
        genericSalt: null,
        strength: null,
        dosageForm: null,
        manufacturer: upcItem.brand || null,
        brand: upcItem.brand || null,
        packSize: upcItem.size || null,
        quantity: upcItem.size || null,
        category: upcItem.category || null,
        imageUrl: upcItem.images?.[0] || null,
        attribution: "Data from UPCitemdb"
      };
      barcodeCache.set(cleanBarcode, { source: "upcitemdb", payload, notFound: false, fetchedAt: now }, BARCODE_FOUND_TTL_MS, now);
      return { found: true, ...payload };
    }
    if (opts.allowAiSearch && opts.pharmacyId && process.env.GEMINI_API_KEY) {
      const gate = aiControls.checkAndConsume({
        pharmacyId: opts.pharmacyId,
        feature: "barcode_search"
      });
      if (gate.allowed) {
        const prompt = `Search the web for exact retail barcode / EAN-13 / GTIN / UPC "${cleanBarcode}". Check if this exact barcode number corresponds to a real medicine, tablet, capsule, syrup, injection, medical product, or OTC health product (especially in India). Only set "found": true if search results clearly link this exact barcode "${cleanBarcode}" to a specific product name. Never guess or invent a product.

Respond with ONLY a single JSON object (no markdown):
{"found": boolean, "brandName": string|null, "genericSalt": string|null, "strength": string|null, "dosageForm": "tablet"|"capsule"|"syrup"|"injection"|"cream"|"drops"|"other"|null, "manufacturer": string|null, "packSize": string|null, "mrp": number|null}`;
        try {
          await catalogLoader();
          const ai = getGeminiClient2();
          const searchRes = await Promise.race([
            ai.models.generateContent({
              model: "gemini-4-hydrogen",
              contents: prompt,
              config: { tools: [{ googleSearch: {} }] }
            }),
            new Promise((_, reject) => setTimeout(() => reject(new Error("Search timeout")), 8e3))
          ]);
          const rawText = (searchRes.text ?? "").trim();
          aiControls.recordCompletion({
            pharmacyId: opts.pharmacyId,
            feature: "barcode_search",
            inputTokens: estimateTokensFromChars(prompt.length),
            outputTokens: estimateTokensFromChars(rawText.length)
          });
          const jsonMatch = rawText.match(/\{[\s\S]*\}/);
          if (jsonMatch) {
            const parsed = JSON.parse(jsonMatch[0]);
            if (parsed?.found === true && typeof parsed?.brandName === "string" && parsed.brandName.trim()) {
              const refMatch = catalogService.matchBrand(parsed.brandName);
              const rec = refMatch?.record;
              const chunks = searchRes.candidates?.[0]?.groundingMetadata?.groundingChunks;
              const firstSource = chunks?.find(
                (c) => c?.web?.title || c?.web?.uri
              )?.web;
              const payload = {
                source: "google_search_barcode",
                brandName: rec?.brandName || parsed.brandName.trim(),
                name: rec?.brandName || parsed.brandName.trim(),
                genericSalt: parsed.genericSalt || rec?.genericSalt || null,
                strength: parsed.strength || rec?.strength || null,
                dosageForm: parsed.dosageForm || rec?.dosageForm || null,
                manufacturer: parsed.manufacturer || rec?.manufacturer || null,
                brand: parsed.manufacturer || rec?.manufacturer || null,
                packSize: parsed.packSize || rec?.packSize || null,
                quantity: parsed.packSize || rec?.packSize || null,
                mrp: typeof parsed.mrp === "number" && parsed.mrp > 0 ? parsed.mrp : rec?.mrp || null,
                category: rec?.category || "Web Barcode Match",
                imageUrl: null,
                attribution: firstSource?.title ? `Google Search (${firstSource.title})` : "Matched via Google Search"
              };
              barcodeCache.set(cleanBarcode, { source: "google_search_barcode", payload, notFound: false, fetchedAt: now }, BARCODE_FOUND_TTL_MS, now);
              return { found: true, ...payload };
            }
          }
        } catch {
          aiControls.recordCompletion({
            pharmacyId: opts.pharmacyId,
            feature: "barcode_search",
            inputTokens: estimateTokensFromChars(prompt.length),
            outputTokens: 0,
            errorCode: "barcode_search_failed"
          });
        }
      }
    }
    barcodeCache.set(cleanBarcode, { source: "none", notFound: true, fetchedAt: now }, BARCODE_NOT_FOUND_TTL_MS, now);
    return { found: false, notFound: true };
  };
  const barcodeLookup = deps.externalBarcodeLookup ?? defaultExternalBarcodeLookup;
  const app2 = express();
  app2.disable("x-powered-by");
  app2.set("trust proxy", 1);
  app2.use(securityHeadersMiddleware);
  app2.use("/api", createApiCorsMiddleware(allowedOrigins));
  app2.use("/api", (req, res, next) => {
    res.on("finish", () => {
      if (res.statusCode === 401 || res.statusCode === 403 || res.statusCode === 429) {
        console.warn("API guard:", req.method, sanitizeLogRoute(req.path), res.statusCode);
      }
    });
    next();
  });
  const jsonSmall = express.json({ limit: "16kb" });
  const jsonAssist = express.json({ limit: "32kb" });
  const jsonInsights = express.json({ limit: "64kb" });
  const jsonAudio = express.json({ limit: "6mb" });
  const jsonPhoto = express.json({ limit: "10mb" });
  app2.get("/api/health", limiters.publicStatsIp, (_req, res) => {
    return res.json({
      ok: true,
      projectId: runtimeCfg.projectId,
      firestoreDatabaseId: runtimeCfg.firestoreDatabaseId
    });
  });
  app2.get("/api/catalog/stats", limiters.publicStatsIp, async (_req, res, next) => {
    try {
      await catalogLoader();
      return res.json(catalogService.getStats());
    } catch (err) {
      return next(err);
    }
  });
  app2.get(
    "/api/auth/platform-admin-status",
    limiters.authCheckIp,
    authMw.requireAuth,
    async (req, res, next) => {
      try {
        const identity = req.authContext.identity;
        const isPlatformAdmin = await membershipResolver.isPlatformAdmin(identity, {
          bypassCache: true
        });
        return res.json({
          isPlatformAdmin,
          role: isPlatformAdmin ? "SUPER_ADMIN" : null
        });
      } catch (err) {
        return next(err);
      }
    }
  );
  app2.get(
    "/api/catalog/search",
    limiters.authCheckIp,
    limiters.catalogSearchIp,
    authMw.requireAuth,
    limiters.catalogSearchUid,
    async (req, res, next) => {
      try {
        await catalogLoader();
        const rawQ = typeof req.query.q === "string" ? req.query.q.trim() : "";
        if (rawQ.length > 120) {
          return res.status(400).json({
            error: "invalid-argument",
            message: "Search query must be 120 characters or fewer."
          });
        }
        const rawLimit = Number(req.query.limit ?? 20);
        const maxResults = Number.isFinite(rawLimit) ? Math.min(50, Math.max(1, Math.round(rawLimit))) : 20;
        const ranked = catalogService.searchRanked(rawQ, { limit: maxResults });
        const results = ranked.candidates.map((c) => ({
          ...c.record,
          score: c.score,
          matchConfidence: c.confidence,
          warnings: c.warnings
        }));
        return res.json({
          totalIndexed: catalogService.getStats().totalCount,
          confidence: ranked.confidence,
          requiresConfirmation: ranked.requiresConfirmation,
          warnings: ranked.warnings,
          results
        });
      } catch (err) {
        return next(err);
      }
    }
  );
  app2.post(
    "/api/catalog/matchBrand",
    limiters.authCheckIp,
    limiters.catalogMatchIp,
    authMw.requireAuth,
    limiters.catalogMatchUid,
    jsonSmall,
    async (req, res, next) => {
      try {
        await catalogLoader();
        const body = req.body || {};
        const brandName = typeof body.brandName === "string" ? body.brandName.trim() : "";
        const strength = typeof body.strength === "string" ? body.strength.trim().slice(0, 80) : null;
        const dosageForm = typeof body.dosageForm === "string" ? body.dosageForm.trim().slice(0, 40) : null;
        const manufacturer = typeof body.manufacturer === "string" ? body.manufacturer.trim().slice(0, 160) : null;
        if (brandName.length > 180) {
          return res.status(400).json({
            error: "invalid-argument",
            message: "Brand name must be 180 characters or fewer."
          });
        }
        const totalIndexed = catalogService.getStats().totalCount;
        if (!brandName) {
          return res.json({
            matched: false,
            confidence: "none",
            requiresConfirmation: true,
            warnings: ["Brand name is required"],
            candidates: [],
            totalIndexed
          });
        }
        const hit = catalogService.matchBrand(brandName, {
          expectedStrength: strength,
          expectedDosageForm: dosageForm,
          expectedManufacturer: manufacturer
        });
        if (!hit) {
          return res.json({
            matched: false,
            confidence: "none",
            requiresConfirmation: true,
            warnings: ["No reliable match found in Indian medicine index"],
            candidates: [],
            totalIndexed
          });
        }
        return res.json({
          matched: true,
          score: hit.score,
          confidence: hit.confidence,
          requiresConfirmation: hit.requiresConfirmation,
          warnings: hit.warnings,
          totalIndexed,
          record: hit.record,
          candidates: hit.candidates.map((c) => ({
            ...c.record,
            score: c.score,
            matchConfidence: c.confidence,
            warnings: c.warnings
          }))
        });
      } catch (err) {
        return next(err);
      }
    }
  );
  const handleBarcodeLookup = (stripHyphens) => async (req, res, next) => {
    try {
      const barcode = req.body?.barcode;
      if (!barcode || typeof barcode !== "string") {
        return res.status(400).json({ error: "invalid-argument", message: "Barcode is required" });
      }
      const cleanBarcode = (stripHyphens ? barcode.replace(/[\s-]/g, "") : barcode.replace(/\s+/g, "")).trim();
      if (!/^[0-9A-Za-z-]{4,32}$/.test(cleanBarcode)) {
        return res.status(400).json({ error: "invalid-argument", message: "Invalid barcode format" });
      }
      const verifiedPharmacyId = req.authContext?.pharmacyId ?? null;
      const result = await barcodeLookup(cleanBarcode, {
        allowAiSearch: Boolean(verifiedPharmacyId),
        pharmacyId: verifiedPharmacyId
      });
      return res.json(result);
    } catch (err) {
      return next(err);
    }
  };
  app2.post(
    "/api/lookupExternalBarcode",
    limiters.authCheckIp,
    limiters.barcodeIp,
    authMw.requireAuth,
    limiters.barcodeUid,
    jsonSmall,
    authMw.requireOptionalPharmacyMember,
    handleBarcodeLookup(false)
  );
  app2.post(
    "/api/lookupBarcode",
    limiters.authCheckIp,
    limiters.barcodeIp,
    authMw.requireAuth,
    limiters.barcodeUid,
    jsonSmall,
    authMw.requireOptionalPharmacyMember,
    handleBarcodeLookup(true)
  );
  app2.post(
    "/api/identifyFromPhoto",
    limiters.authCheckIp,
    authMw.requireAuth,
    limiters.photoOcrUid,
    jsonPhoto,
    authMw.requirePharmacyMember,
    async (req, res, next) => {
      try {
        const verifiedPharmacyId = req.authContext.pharmacyId;
        const result = await aiRunners.identifyFromPhoto(req.body, verifiedPharmacyId, aiControls);
        return res.status(result.status).json(result.body);
      } catch (err) {
        return next(err);
      }
    }
  );
  app2.post(
    "/api/ai/catalogue-assist",
    limiters.authCheckIp,
    authMw.requireAuth,
    limiters.catalogueAssistUid,
    jsonAssist,
    authMw.requirePharmacyMember,
    async (req, res, next) => {
      try {
        const verifiedPharmacyId = req.authContext.pharmacyId;
        const result = await aiRunners.catalogueAssist(req.body, verifiedPharmacyId, aiControls);
        return res.status(result.status).json(result.body);
      } catch (err) {
        return next(err);
      }
    }
  );
  app2.post(
    "/api/ai/transcribe-search",
    limiters.authCheckIp,
    authMw.requireAuth,
    limiters.voiceTranscribeUid,
    jsonAudio,
    authMw.requirePharmacyMember,
    async (req, res, next) => {
      try {
        const verifiedPharmacyId = req.authContext.pharmacyId;
        const result = await aiRunners.transcribeSearch(req.body, verifiedPharmacyId, aiControls);
        return res.status(result.status).json(result.body);
      } catch (err) {
        return next(err);
      }
    }
  );
  app2.post(
    "/api/ai/insights",
    limiters.authCheckIp,
    authMw.requireAuth,
    limiters.insightsUid,
    jsonInsights,
    authMw.requirePharmacyOwnerOrAdmin(false),
    async (req, res, next) => {
      try {
        const verifiedPharmacyId = req.authContext.pharmacyId;
        const result = await aiRunners.insights(req.body, verifiedPharmacyId, aiControls);
        return res.status(result.status).json(result.body);
      } catch (err) {
        return next(err);
      }
    }
  );
  app2.get(
    "/api/ai/usage",
    limiters.authCheckIp,
    authMw.requireAuth,
    limiters.aiUsageUid,
    authMw.requirePharmacyOwnerOrAdmin(false),
    (req, res, next) => {
      try {
        const verifiedPharmacyId = req.authContext.pharmacyId;
        return res.json(aiControls.getUsageSummary(verifiedPharmacyId));
      } catch (err) {
        return next(err);
      }
    }
  );
  app2.post(
    "/api/ai/controls",
    limiters.authCheckIp,
    authMw.requireAuth,
    limiters.aiControlsUid,
    jsonSmall,
    authMw.requirePharmacyOwnerOrAdmin(true),
    (req, res, next) => {
      try {
        const verifiedPharmacyId = req.authContext.pharmacyId;
        const rawBody = req.body || {};
        const { pharmacyId: _ignored, ...patch } = rawBody;
        const parsedPatch = AiControlPatchSchema.safeParse(patch);
        if (!parsedPatch.success) {
          return res.status(400).json({
            error: "invalid-argument",
            message: "Invalid AI quota or feature toggle values."
          });
        }
        const updated = aiControls.updateControls(verifiedPharmacyId, parsedPatch.data);
        return res.json(updated);
      } catch (err) {
        return next(err);
      }
    }
  );
  app2.use("/api", apiNotFoundHandler);
  const finalizeErrorHandlers2 = () => {
    app2.use(sanitizedErrorHandler);
  };
  return { app: app2, barcodeCache, finalizeErrorHandlers: finalizeErrorHandlers2 };
}

// server.ts
dotenv.config();
var PORT = Number(process.env.PORT) || 3e3;
var { app, finalizeErrorHandlers } = createApp();
async function startServer() {
  const server = http.createServer(app);
  const distDir = path4.resolve(process.cwd(), "dist");
  const runningSourceTs = typeof process.argv[1] === "string" && process.argv[1].endsWith("server.ts");
  const isProduction = process.env.NODE_ENV === "production" || !runningSourceTs && fs4.existsSync(path4.join(distDir, "index.html"));
  if (isProduction) {
    app.use(express2.static(distDir, { index: false }));
    app.get("*", (req, res, next) => {
      if (req.path.startsWith("/api/")) {
        next();
        return;
      }
      res.sendFile(path4.join(distDir, "index.html"));
    });
  } else {
    const { createServer: createViteServer } = await import("vite");
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        hmr: false,
        ws: false,
        watch: null
      },
      appType: "spa"
    });
    app.get("/@vite/client", async (req, res, next) => {
      try {
        const result = await vite.transformRequest("/@vite/client");
        if (result && result.code) {
          const patched = result.code.replace(
            "transport.connect(createHMRHandler(handleMessage));",
            "/* HMR WebSocket disabled */"
          ).replace(
            'else throw new SendBeforeConnectError("send was called before connect");',
            "else return;"
          ).replace(
            'else throw new SendBeforeConnectError("invoke was called before connect");',
            "else return;"
          );
          res.type("application/javascript").send(patched);
          return;
        }
      } catch {
      }
      next();
    });
    app.use(vite.middlewares);
  }
  finalizeErrorHandlers();
  server.listen(PORT, "0.0.0.0", () => {
    console.log(`Medical Zen server running at http://0.0.0.0:${PORT}`);
    medicineReferenceIndex.loadFromGzipCsv(getDefaultDatasetPath()).then(() => {
      const stats = medicineReferenceIndex.getStats();
      console.log(`Loaded ${stats.totalCount.toLocaleString()} Indian medicines into reference index.`);
    }).catch(() => {
      console.error("Failed to preload 250k medicine index.");
    });
  });
}
startServer();
