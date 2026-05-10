const express = require("express");
const axios   = require("axios");
const cors    = require("cors");

const app        = express();
const PORT       = 3001;
const SOLR_BASE  = "http://localhost:8983/solr/student_records";
const SOLR_SEL   = `${SOLR_BASE}/select`;
const SOLR_SCHEM = `${SOLR_BASE}/schema`;
const SOLR_UPD   = `${SOLR_BASE}/update`;

app.use(cors());
app.use(express.json());

// ─────────────────────────────────────────────────────────────────────────────
// SCHEMA BOOTSTRAP
// Runs once on startup. Adds sortable/facetable string copy-fields so that:
//   • department_str  → exact filter & faceting  (Solr string type)
//   • name_str        → sorting A-Z              (Solr string type)
//   • gpa_d           → numeric range & sort     (Solr pdouble type)
//   • year_i          → numeric sort             (Solr pint type)
//
// Why needed: Solr auto-detects CSV text as "text_general" (tokenised/analysed).
// You CANNOT facet or sort on text_general. Copy-fields to string/numeric types
// solve this without re-indexing the raw data.
// Safe to call repeatedly — already-existing fields are silently skipped.
// ─────────────────────────────────────────────────────────────────────────────
async function bootstrapSchema() {
  const post = async (body) => {
    try {
      await axios.post(SOLR_SCHEM, body, {
        headers: { "Content-Type": "application/json" },
      });
    } catch (_) {
      // Field or copy-field already exists — ignore.
    }
  };

  const fields = [
    { name: "department_str", type: "string",  stored: true, multiValued: false, docValues: true },
    { name: "name_str",       type: "string",  stored: true, multiValued: false, docValues: true },
    { name: "gpa_d",          type: "pdouble", stored: true, multiValued: false, docValues: true },
    { name: "year_i",         type: "pint",    stored: true, multiValued: false, docValues: true },
  ];

  for (const f of fields) {
    await post({ "add-field": f });
    console.log(`[Schema] field ready: ${f.name} (${f.type})`);
  }

  const copies = [
    { source: "department", dest: "department_str" },
    { source: "name",       dest: "name_str"       },
    { source: "gpa",        dest: "gpa_d"          },
    { source: "year",       dest: "year_i"         },
  ];

  for (const c of copies) {
    await post({ "add-copy-field": c });
    console.log(`[Schema] copy-field: ${c.source} → ${c.dest}`);
  }

  // Soft commit so copy-fields apply to already-indexed documents
  try {
    await axios.get(`${SOLR_UPD}?softCommit=true`);
    console.log("[Schema] soft commit OK");
  } catch (_) {}

  console.log("[Schema] bootstrap complete\n");
}

// ─────────────────────────────────────────────────────────────────────────────
// Maps the simple sort keys the frontend sends to real Solr field names.
// Must use the _str / _d / _i copy-fields — original fields aren't sortable.
// ─────────────────────────────────────────────────────────────────────────────
const SORT_MAP = {
  "gpa desc":  "gpa_d desc",
  "gpa asc":   "gpa_d asc",
  "name asc":  "name_str asc",
  "name desc": "name_str desc",
  "year asc":  "year_i asc",
  "year desc": "year_i desc",
};

// ─────────────────────────────────────────────────────────────────────────────
// GET /search
//
// Query params accepted from the React frontend:
//   q      – free-text search string (name / dept / courses)
//   dept   – exact department name for facet filter
//   gpa    – Solr range e.g. [3.7 TO *]
//   sort   – one of the SORT_MAP keys above
//   start  – pagination offset (default 0)
//   rows   – page size (default 6)
// ─────────────────────────────────────────────────────────────────────────────
app.get("/search", async (req, res) => {
  try {
    const {
      q     = "",
      dept  = "",
      gpa   = "",
      sort  = "",
      start = 0,
      rows  = 6,
    } = req.query;

    const params = new URLSearchParams();
    params.set("wt",    "json");
    params.set("start", start);
    params.set("rows",  rows);

    const term = q.trim();
    if (term && term !== "*:*") {
      // eDisMax: searches name, department, courses with field-level boosts.
      // The ~1 after mm means at least 1 search token must match.
      params.set("defType", "edismax");
      params.set("q",       term);
      params.set("qf",      "name^4 department^3 courses^2");
      params.set("pf",      "name^6 department^4");
      params.set("mm",      "1");
    } else {
      params.set("q", "*:*");
    }

    // Department filter — exact match on string copy-field
    if (dept && dept !== "All Departments") {
      params.append("fq", `department_str:"${dept}"`);
    }

    // GPA range filter — numeric copy-field
    if (gpa) {
      params.append("fq", `gpa_d:${gpa}`);
    }

    // Sort
    if (sort && SORT_MAP[sort]) {
      params.set("sort", SORT_MAP[sort]);
    }

    // Faceting — must use string type copy-field
    params.set("facet",               "true");
    params.set("facet.field",         "department_str");
    params.set("facet.mincount",      "1");
    params.set("facet.limit",         "20");

    // Highlighting — across all three text fields
    params.set("hl",                  "true");
    params.set("hl.fl",               "name,department,courses");
    params.set("hl.simple.pre",       "<em>");
    params.set("hl.simple.post",      "</em>");
    params.set("hl.snippets",         "3");
    params.set("hl.fragsize",         "200");
    params.set("hl.requireFieldMatch","false");
    params.set("hl.usePhraseHighlighter","true");

    const url = `${SOLR_SEL}?${params.toString()}`;
    console.log(`[Search] ${decodeURIComponent(url)}`);

    const { data } = await axios.get(url);

    res.json({
      docs:         data.response?.docs                            || [],
      total:        data.response?.numFound                        || 0,
      facets:       data.facet_counts?.facet_fields?.department_str || [],
      highlighting: data.highlighting                              || {},
    });

  } catch (err) {
    console.error("[Search error]", err.response?.data || err.message);
    res.status(500).json({
      error: err.message,
      solr:  err.response?.data,
    });
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// GET /suggest?q=<prefix>
//
// Returns autocomplete suggestions. Uses a wildcard prefix query against
// name + department + courses. No separate suggest component needed.
// Returns up to 8 deduplicated suggestions tagged by type.
// ─────────────────────────────────────────────────────────────────────────────
app.get("/suggest", async (req, res) => {
  try {
    const term = (req.query.q || "").trim();
    if (term.length < 1) return res.json({ suggestions: [] });

    // Escape special Solr chars in the prefix
    const safe = term.replace(/[+\-&|!(){}[\]^"~*?:\\]/g, "\\$&");

    const params = new URLSearchParams({
      wt:      "json",
      defType: "edismax",
      q:       `${safe}*`,
      qf:      "name department courses",
      rows:    "10",
      fl:      "name,department,courses",
    });

    const { data } = await axios.get(`${SOLR_SEL}?${params}`);
    const docs = data.response?.docs || [];

    const seen = new Set();
    const suggestions = [];

    const pick = (val) => (Array.isArray(val) ? val[0] : val) || "";

    for (const doc of docs) {
      const name = pick(doc.name);
      const dept = pick(doc.department);

      // Student name suggestion
      if (name && name.toLowerCase().includes(term.toLowerCase()) && !seen.has(name)) {
        seen.add(name);
        suggestions.push({ label: name, type: "student" });
      }

      // Department suggestion
      if (dept && dept.toLowerCase().includes(term.toLowerCase()) && !seen.has(dept)) {
        seen.add(dept);
        suggestions.push({ label: dept, type: "department" });
      }

      // Individual course tokens from the courses string
      const coursesRaw = pick(doc.courses);
      if (coursesRaw) {
        const courseList = coursesRaw.split(",").map(c => c.trim());
        for (const c of courseList) {
          if (c && c.toLowerCase().includes(term.toLowerCase()) && !seen.has(c)) {
            seen.add(c);
            suggestions.push({ label: c, type: "course" });
          }
        }
      }

      if (suggestions.length >= 8) break;
    }

    res.json({ suggestions });
  } catch (err) {
    console.error("[Suggest error]", err.message);
    res.json({ suggestions: [] });
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// GET /fields  —  debug: list all schema fields
// ─────────────────────────────────────────────────────────────────────────────
app.get("/fields", async (req, res) => {
  try {
    const { data } = await axios.get(`${SOLR_SCHEM}/fields`);
    res.json(data);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ─────────────────────────────────────────────────────────────────────────────
app.listen(PORT, async () => {
  console.log(`\n✓  Proxy listening at  http://localhost:${PORT}`);
  console.log(`   Solr core          → ${SOLR_BASE}\n`);
  await bootstrapSchema();
});