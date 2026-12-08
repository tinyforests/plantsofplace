#!/usr/bin/env node
'use strict';

// Run with the inventory JSON generated from FMEG's production plant palettes.
// Taxonomic qualifiers are preserved; this does not infer botanical synonyms.
const fs = require('node:fs');
const path = require('node:path');
const inputPath = process.argv[2];
if (!inputPath) throw new Error('Usage: node scripts/sync-email-species.cjs /path/to/fmeg-email-species.json');
const inventory = JSON.parse(fs.readFileSync(inputPath, 'utf8'));
const taxa = inventory.taxa.filter(taxon => !taxon.testOnly).map(taxon => ({
  scientificName: taxon.scientificName,
  commonNames: taxon.commonNames,
  layers: taxon.layers,
  evcs: taxon.evcCodes.map(code => {
    const evc = inventory.evcs.find(item => item.code === code);
    if (!evc) throw new Error('Missing EVC ' + code);
    return { code, name: evc.name };
  })
}));
if (taxa.length !== inventory.summary.productionTaxonCount) throw new Error('Production count mismatch');
const keys = taxa.map(taxon => taxon.scientificName.trim().replace(/\s+/g, ' ').toLowerCase());
if (new Set(keys).size !== keys.length) throw new Error('Duplicate botanical key');
const output = {
  title: 'Plants of Place — FMEG catalogue',
  sourceCommit: inventory.sourceCommit,
  generatedAt: inventory.generatedAt,
  matchingRule: inventory.matchingRule,
  sources: inventory.sources,
  taxa
};
const outputPath = path.join(__dirname, '../data/email-species.json');
fs.mkdirSync(path.dirname(outputPath), { recursive: true });
fs.writeFileSync(outputPath, JSON.stringify(output, null, 2) + '\n');
console.log('Exported ' + taxa.length + ' production taxa to data/email-species.json');
