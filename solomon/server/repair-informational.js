const fs = require("fs");
const path = "server/src/intelligence/informational-engine.ts";

let src = fs.readFileSync(path, "utf8");

const start = src.indexOf("export function buildInformationalResult");
if (start === -1) {
  throw new Error("Could not find buildInformationalResult");
}

const braceStart = src.indexOf("{", start);
if (braceStart === -1) {
  throw new Error("Could not find function opening brace");
}

let depth = 0;
let end = -1;

for (let i = braceStart; i < src.length; i++) {
  if (src[i] === "{") depth++;
  if (src[i] === "}") depth--;
  if (depth === 0) {
    end = i + 1;
    break;
  }
}

if (end === -1) {
  throw new Error("Could not find function closing brace");
}

const fixed = `export function buildInformationalResult(
  request: DecisionRequest,
  classification: IntentClassification,
): InformationalResult {
  const query = request.query.toLowerCase();

  const isMixedRestaurantDealershipMargin =
    (query.includes("margin") || query.includes("profit")) &&
    query.includes("restaurant") &&
    (query.includes("dealership") || query.includes("used car") || query.includes("car dealer") || query.includes("automotive"));

  if (isMixedRestaurantDealershipMargin) {
    const reasoningTrace = [
      {
        step: "Intent Classification",
        reasoning: \`Query classified as mixed-business margin strategy. Signals: \${classification.signals.join(", ")}.\`,
        confidence: classification.confidence,
      },
      {
        step: "Business Decomposition",
        reasoning: "Separated restaurant and used-car dealership because their margin levers are different.",
        confidence: 0.9,
      },
      {
        step: "Output Guard",
        reasoning: "Reference/business guidance only. No online research or external connector required.",
        confidence: 1.0,
      },
    ];

    return {
      framework: "informational-mixed-business-margin",
      confidence: 0.86,
      confidenceDrivers: [
        "Detected restaurant plus used-car dealership",
        "Detected profit-margin improvement goal",
        "Local business reasoning used",
      ],
      verdict: "CONDITIONS",
      providerDisplayName: "Solomon Knowledge Base",
      executiveSummary:
        "Profit margin = profit / revenue. Restaurant and dealership margins must be improved separately because their cost structures are different. The restaurant likely leaks margin through food cost, labor timing, waste, menu mix, and repeat visits. The dealership likely leaks margin through acquisition cost, reconditioning cost, days-to-sell, finance/add-on margin, and advertising cost per sale.",
      nextSteps: [
        "Restaurant - highest impact first: measure food cost percentage by item, then push high-margin menu items, bundles, drinks, sides, desserts, and loyalty offers.",
        "Restaurant - reduce waste without hurting service: track spoilage, remakes, comps, over-portioning, and prep timing by shift.",
        "Restaurant - improve labor efficiency without cutting staff: schedule by rush windows, cross-train roles, and reduce idle/prep mismatch.",
        "Restaurant - renegotiate high-volume ingredients and compare vendors monthly.",
        "Dealership - highest impact first: reduce average days-to-sell because slow inventory creates carrying cost, price cuts, and cash drag.",
        "Dealership - improve acquisition discipline: track auction, private-party, and trade-in source margins; stop buying units that usually exceed reconditioning targets.",
        "Dealership - separate front-end vehicle gross from back-end F&I profit, warranty, GAP, service contracts, and add-on attach rate.",
        "Dealership - cut advertising channels that produce leads but not buyers; measure ad spend per sold unit, not lead count.",
        "Cross-business - centralize admin, bookkeeping, customer follow-up, vendor tracking, and reporting where possible.",
        "Cross-business - use Solomon CRM to drive repeat contact: restaurant repeat visits and dealership follow-up, service, warranty, and referral opportunities.",
      ],
      keyRisks: [
        "Do not raise prices blindly. Keep pricing competitive by increasing perceived value, bundles, add-ons, and premium options first.",
        "Do not cut staff if customer experience is a constraint. Improve scheduling, workflow, and task allocation instead.",
        "Do not treat restaurant margins and dealership margins the same. They have different cost structures.",
        "A precise 20% improvement target cannot be calculated without current margin baseline and cost breakdowns.",
      ],
      changeMindFactors: [
        "Restaurant numbers needed: food cost %, labor cost %, rent/overhead, average ticket, monthly transactions, waste/spoilage %, top 10 items by margin.",
        "Dealership numbers needed: units sold/month, average gross profit per unit, acquisition cost, reconditioning cost, days-to-sell, F&I profit per sale, ad spend per sale, floorplan/interest cost.",
        "Overall numbers needed: current net profit, current net margin %, target timeframe, shared overhead, and cash reserves.",
      ],
      reasoningTrace,
      rawModel: "solomon-informational-v1",
      intentType: "INFORMATIONAL",
      topicLabel: "Mixed Business Profit Margin Strategy",
    };
  }

  const topic = detectTopic(request.query);
  const content = TOPIC_CONTENT[topic];

  const reasoningTrace = [
    {
      step: "Intent Classification",
      reasoning: \`Query classified as INFORMATIONAL. Signals: \${classification.signals.join(", ")}.\`,
      confidence: classification.confidence,
    },
    {
      step: "Topic Detection",
      reasoning: \`Primary topic identified: \${content.topicLabel}. Routing to structured definition and benchmark database.\`,
      confidence: 0.88,
    },
    {
      step: "Content Assembly",
      reasoning: \`Generated definition, \${content.howToUse.length} usage guidelines, \${content.benchmarks.length} benchmark data points, and \${content.relatedTerms.length} related terms.\`,
      confidence: 0.9,
    },
    {
      step: "Output Guard",
      reasoning: "Non-DECISION intent. Output is REFERENCE INFORMATION, not a governance decision.",
      confidence: 1.0,
    },
  ];

  return {
    framework: \`informational-\${topic.toLowerCase().replace(/_/g, "-")}\`,
    confidence: 0.9,
    confidenceDrivers: [
      \`Topic: \${content.topicLabel}\`,
      \`\${content.benchmarks.length} benchmark data points available\`,
      "Deterministic reference content - high reliability",
    ],
    verdict: "CONDITIONS",
    providerDisplayName: "Solomon Knowledge Base",
    executiveSummary: content.definition,
    nextSteps: content.howToUse,
    keyRisks: content.benchmarks,
    changeMindFactors: content.relatedTerms.map((t) => \`Related: \${t}\`),
    reasoningTrace,
    rawModel: "solomon-informational-v1",
    intentType: "INFORMATIONAL",
    topicLabel: content.topicLabel,
  };
}`;

src = src.slice(0, start) + fixed + src.slice(end);

fs.writeFileSync(path, src);
console.log("Patched buildInformationalResult safely.");
