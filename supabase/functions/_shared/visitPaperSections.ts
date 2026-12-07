import { templateForVisit, type TemplateField } from "./visitTemplates.ts";

export type PaperSection = { key: string; label: string; fields: TemplateField[] };
export type Step = { key: string; label: string; short: string };

export const checkGroups = {
  carry: [
    ["outside_entry", "Outside entry professional & clean"],
    ["carryout_lobby", "Carry-out lobby clean & presentable"],
    ["glass_clean", "All glass clean, including drive-through"],
    ["tv_monitors", "All TV monitors working"],
  ],
  dough: [
    ["dough_window", "All dough within window of use"],
    ["dough_room_temp", "All sizes at room temperature"],
    ["dough_proofed", "Dough properly proofed"],
    ["dough_sizes", "All sizes available"],
  ],
  food: [
    ["shelf_life", "Products within shelf life"],
    ["thermometers", "Thermometers in use"],
    ["products_dated", "All products properly dated"],
    ["temperatures", "Proper temperatures (coolers/walk-ins)"],
    ["sauce_management", "Sauce management (RTU, no walk-in bottles)"],
  ],
  employee: [
    ["uniform_attire", "All team members in proper uniform/attire"],
    ["grooming", "Grooming standards maintained"],
    ["work_area", "Work area clean and organized"],
    ["office_clean", "Office clean"],
    ["food_handling", "Proper food handling and gloves available"],
  ],
  systems: [
    ["menus", "Menus going out with every order"],
    ["car_toppers", "Car toppers on"],
    ["hot_bags", "Hot bags clean"],
    ["prep_list", "Daily prep list in use"],
    ["food_order", "Food order process followed"],
    ["schedule_labor", "Schedule / labor in place"],
    ["maintenance", "Maintenance issues"],
    ["prp_sheet", "PRP sheet"],
    ["dough_projection", "Dough projection sheets in use"],
    ["promo_training", "Team trained on current promos"],
  ],
  overall: [
    ["interior", "Interior clean & organized"],
    ["exterior", "Exterior clean (parking lot, walkways, dumpster)"],
    ["restrooms", "Restrooms clean & stocked"],
    ["coke_cooler", "Coke cooler stocked"],
    ["overall_grooming", "Grooming standards maintained"],
    ["equipment", "Equipment clean and in good condition"],
  ],
} as const;

export const productItems = ["Pizza 1", "Pizza 2", "Pizza 3", "Pizza 4", "Pizza 5", "5-Cut Test", "Scale / Job Aids in Use", "Baking Equipment Clean"];
export const steps: Step[] = [
  { key: "details", label: "Visit details", short: "Details" },
  { key: "carry", label: "Carry-out experience", short: "Carry-out" },
  { key: "product", label: "Product evaluation", short: "Product" },
  { key: "dough_food", label: "Dough & food safety", short: "Food safety" },
  { key: "employee", label: "Employee work area", short: "Work area" },
  { key: "urgent", label: "Urgent items", short: "Urgent" },
  { key: "systems", label: "Systems & operations", short: "Systems" },
  { key: "goals", label: "Store goals", short: "Goals" },
  { key: "recap", label: "Overall image & recap", short: "Recap" },
  { key: "review", label: "Review & submit", short: "Review" },
];

const paperCheckFields = (items: readonly (readonly [string, string])[]): TemplateField[] =>
  items.flatMap(([key, label]) => [
    { key: `checks.${key}.rating`, label, options: ["Yes", "No", "N/A"] },
    { key: `checks.${key}.comment`, label: "Comment" },
  ]);

const paperDetails: PaperSection = { key: "details", label: "Visit details", fields: [
  { key: "store_id", label: "Store number or name" },
  { key: "visitDate", label: "Visit date (MM/DD/YYYY)", type: "date" },
  { key: "visitTime", label: "Visit time (include AM or PM)", type: "time" },
  { key: "managerName", label: "Manager on duty" },
] };
const generalPaperFields: Record<string, TemplateField[]> = {
  carry: paperCheckFields(checkGroups.carry),
  product: productItems.flatMap((label, index) => [
    { key: `products.product_${index}.rating`, label, options: ["Great", "Remake"] },
    { key: `products.product_${index}.comment`, label: "Comment" },
  ]),
  dough_food: paperCheckFields([...checkGroups.dough, ...checkGroups.food]),
  employee: paperCheckFields(checkGroups.employee),
  urgent: Array.from({ length: 4 }, (_, index) => [
    { key: `urgentItems.${index}.item`, label: `Urgent item ${index + 1}` },
    { key: `urgentItems.${index}.assignedTo`, label: "Assigned to" },
    { key: `urgentItems.${index}.completionTime`, label: "Completion time (include AM or PM)", type: "time" as const },
  ]).flat(),
  systems: paperCheckFields(checkGroups.systems),
  goals: [
    { key: "goals.posted", label: "Are store goals posted and updated?", options: ["Yes", "No"] },
    { key: "goals.needsAdjustment", label: "Goals needing adjustment", type: "textarea" },
    { key: "goals.onTrack", label: "Goals on track", type: "textarea" },
  ],
  recap: [
    ...paperCheckFields(checkGroups.overall),
    ...Array.from({ length: 3 }, (_, index) => [
      { key: `keyWins.${index}`, label: `Key win ${index + 1}` },
      { key: `opportunities.${index}`, label: `Coaching opportunity ${index + 1}` },
    ]).flat(),
    ...Array.from({ length: 4 }, (_, index) => [
      { key: `followUps.${index}.item`, label: `Follow-up item ${index + 1}` },
      { key: `followUps.${index}.owner`, label: "Owner" },
      { key: `followUps.${index}.dueDate`, label: "Due date (MM/DD/YYYY)", type: "date" as const },
      { key: `followUps.${index}.completed`, label: "Completed?", options: ["Yes", "No"] },
    ]).flat(),
  ],
};
const generalPaperSections = steps.slice(1, -1).map(step => ({ ...step, fields: generalPaperFields[step.key] }));
export const visitPaperSections = (visitType: string): PaperSection[] => {
  const template = templateForVisit(visitType);
  const managerLabel = template?.managerLabel;
  return [
    managerLabel ? { ...paperDetails, fields: paperDetails.fields.map(field =>
      field.key === "managerName" ? { ...field, label: managerLabel } : field) } : paperDetails,
    ...(template ? template.sections.map(section => ({
      ...section,
      fields: section.fields.map(field => ({
        ...field,
        key: `templateData.${field.key}`,
        label: field.type === "time" ? `${field.label} (include AM or PM)`
          : field.type === "date" ? `${field.label} (MM/DD/YYYY)` : field.label,
      })),
    })) : generalPaperSections),
    { key: "review", label: "Final review", fields: [] },
  ];
};
