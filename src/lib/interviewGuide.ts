export const interviewRoles = {
  csr: { label: "Customer Service Representative", length: "5–10 minutes", hours: ["Under 15", "15–25", "25–35", "35+"], prompts: [
    "A customer says their order is wrong. What would you say and do?",
    "Phones are ringing and orders are piling up. What comes first, and how would you help the team?",
  ] },
  driver: { label: "Delivery Expert", length: "5–10 minutes", hours: ["Under 15", "15–25", "25–35", "35+"], prompts: [
    "You're running late with an order. How would you handle the delay safely?",
    "You can't find the delivery address. What would you do next?",
  ] },
  manager: { label: "Shift Manager / Potential GM", length: "Up to 20 minutes", hours: ["25–35", "35–40", "40+", "Other"], prompts: [
    "You're short-staffed and orders are backing up. What's your first move?",
    "A team member keeps missing a quality standard. How would you coach them?",
    "Tell me about a mistake you owned as a leader. What changed afterward?",
    "What would you want to learn before taking on more responsibility?",
  ] },
} as const;

export type InterviewRole = keyof typeof interviewRoles;
export const interviewDays = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"] as const;
export const recommendations = { hire: "Recommend hire", follow_up: "Needs follow-up", do_not_hire: "Do not recommend" } as const;
export const hiringOutcomes = { pending: "Decision pending", background_sent: "Background sent", hired: "Hired", not_hired: "Not hired" } as const;
export const interviewStatuses = { scheduled: "Scheduled", no_show: "No-show", completed: "Interview complete" } as const;
export type HiringOutcome = keyof typeof hiringOutcomes;
export const interviewReadiness = {
  on_time: "Arrived on time",
  minimum_age: "Meets the minimum age for this role?",
  work_authorization: "Authorized to work in the U.S.?",
  essential_duties: "Can perform the essential duties described?",
  reliable_arrival: "Can reliably get to scheduled shifts?",
  peak_shifts: "Can work the required peak shifts and holidays?",
  food_experience: "Food service experience?",
  delivery_experience: "Delivery experience?",
  driving_requirements: "Can meet the license, vehicle and insurance requirements?",
} as const;
type ReadinessKey = keyof typeof interviewReadiness;
export const interviewWrapUp = {
  duties: "Reviewed job duties",
  uniform: "Reviewed uniform standards",
  pay: "Reviewed pay",
  questions: "Invited candidate questions",
} as const;
export type InterviewGuide = {
  mode: "mobile" | "paper"; answers: string[]; hours: string; other_hours: string; preferred_shifts: string; availability: string[];
  availability_confirmed: boolean; notes: string; recommendation: keyof typeof recommendations | ""; next_step: string;
  driver_requirements: "pending" | "verified";
  question_set?: "original" | "readiness";
  readiness?: Partial<Record<ReadinessKey, "yes" | "no" | "follow_up">>;
  wrap_up?: Partial<Record<keyof typeof interviewWrapUp, boolean>>;
};
export type Interview = {
  id: string; store_id: string; candidate_name: string; job_role: InterviewRole; interviewer_name: string;
  starts_at: string; status: keyof typeof interviewStatuses; hiring_outcome: HiringOutcome; guide: Partial<InterviewGuide>; updated_at: string;
};
export const blankInterviewGuide = (): InterviewGuide => ({
  mode:"mobile",answers:[],hours:"",other_hours:"",preferred_shifts:"",availability:[],
  availability_confirmed:false,notes:"",recommendation:"",next_step:"",driver_requirements:"pending",question_set:"readiness",
});
export const interviewQuestionSet = (guide: Partial<InterviewGuide>) =>
  guide.question_set ?? (guide.answers?.some(Boolean) ? "original" : "readiness");

const originalQuestions = (role: InterviewRole) => [
  "What drew you to Domino's, and what would you bring to this role?",
  "Tell me about a time your team counted on you. What did you do?",
  ...interviewRoles[role].prompts,
];
const readinessQuestions: Record<InterviewRole, readonly string[]> = {
  csr: [
    "Why Domino's, and what would you bring to the team?",
    "Tell me about a time you helped an upset customer or worked through a disagreement.",
  ],
  driver: [
    "Why Domino's, and what would you bring to the team?",
    "You're running late with an order. How would you handle the delay safely and keep the customer informed?",
  ],
  manager: [
    "Why Domino's leadership, and what did you learn from your last role?",
    "You're short-staffed and orders are backing up. What would you do first?",
    "Tell me how you coached someone through a missed standard or difficult conversation.",
    "What leadership responsibility would you like to grow into over the next year?",
  ],
};
export const interviewQuestions = (role: InterviewRole, questionSet: InterviewGuide["question_set"] = "readiness") =>
  questionSet === "original" ? originalQuestions(role) : readinessQuestions[role];

export function interviewReadinessKeys(role: InterviewRole): ReadinessKey[] {
  const common: ReadinessKey[] = ["on_time","minimum_age","work_authorization","essential_duties","reliable_arrival","peak_shifts","food_experience"];
  if (role === "driver") common.push("delivery_experience","driving_requirements");
  return common;
}
export const interviewDate = (value: string) => new Intl.DateTimeFormat("en-US", {
  dateStyle:"medium",timeStyle:"short",timeZone:"America/Chicago",
}).format(new Date(value));
export const interviewLocalDay = (value: string) => new Intl.DateTimeFormat("en-CA", {
  year:"numeric",month:"2-digit",day:"2-digit",timeZone:"America/Chicago",
}).format(new Date(value));
const centralHour = new Intl.DateTimeFormat("en-US", { hour:"2-digit",hourCycle:"h23",timeZone:"America/Chicago" });
export function interviewDayBoundary(date: string, nextDay = false) {
  const probe = new Date(Date.parse(`${date}T06:00:00Z`) + (nextDay ? 86400000 : 0));
  probe.setUTCHours(6-Number(centralHour.format(probe)));
  return probe.toISOString();
}
