import {
  interviewDate, interviewDays, interviewQuestionSet, interviewQuestions, interviewReadiness,
  interviewReadinessKeys, interviewRoles, interviewWrapUp, type Interview,
} from "./interviewGuide";

export async function downloadInterviewGuide(item: Interview, store: string) {
  const { jsPDF } = await import("jspdf");
  const pdf = new jsPDF({ unit: "pt", format: "letter" });
  const role = interviewRoles[item.job_role];
  const questionSet = interviewQuestionSet(item.guide ?? {});
  const header = (label: string, y: number) => {
    pdf.setFont("helvetica","bold").setFontSize(11).setTextColor("#006DA9");
    pdf.text(label,40,y);
  };
  const label = (s: string,x: number,y: number,size=9) => {
    pdf.setFont("helvetica","normal").setFontSize(size).setTextColor("#0B2039").text(s,x,y);
  };
  const line = (x: number,y: number,right=572) => pdf.setDrawColor("#A6B8CA").setLineWidth(.45).line(x,y,right,y);
  const box = (s: string,x: number,y: number) => {
    pdf.setDrawColor("#445C73").rect(x,y-7,7,7);
    label(s,x+12,y);
  };
  pdf.setFillColor("#0B2039").roundedRect(40,36,532,76,8,8,"F");
  pdf.setFont("helvetica","bolditalic").setFontSize(19).setTextColor("#FF5262").text("DA",54,61);
  pdf.setTextColor("#65BFFF").text("SH",81,61);
  pdf.setTextColor("#FFFFFF").setFontSize(22).text("We only hire GREAT people",54,94);
  pdf.setFont("helvetica","bold").setFontSize(10).text("TEAM POWERS",487,59);
  pdf.setTextColor("#0B2039").setFontSize(16).text(role.label,40,137);
  label(role.length,452,137,10);
  const name = (value: string, maxWidth: number) => pdf.splitTextToSize(value,maxWidth)[0] ?? "";
  label(`Applicant  ${name(item.candidate_name,220)}`,40,160);
  label(`Store  ${name(store,130)}`,335,160);
  label(`Interviewer  ${name(item.interviewer_name,210)}`,40,177);
  label(`${interviewDate(item.starts_at)} Central`,335,177);
  let y=203;
  if (questionSet==="readiness") {
    header("Work readiness",y);
    label("Yes",440,y+17);
    label("No",484,y+17);
    label("Follow up",516,y+17);
    y+=31;
    for (const key of interviewReadinessKeys(item.job_role)) {
      label(interviewReadiness[key],40,y);
      for (const x of [443,485,535]) pdf.setDrawColor("#445C73").rect(x,y-7,7,7);
      y+=15;
    }
    y+=7;
  }
  header("Ask for examples",y);
  y+=19;
  for (const [i,q] of interviewQuestions(item.job_role,questionSet).entries()) {
    label(`${i+1}. ${q}`,40,y,9.5);
    line(54,y+14);
    if (questionSet==="original") line(54,y+29);
    y+=questionSet==="original"?39:28;
  }
  if (item.job_role==="driver") {
    label("Driver requirements",40,y);
    box("Verified",180,y);
    box("Pending",280,y);
    label("License, driving record, vehicle and insurance",375,y,8);
    y+=22;
  }
  header("Confirm availability",y);
  label("Hours wanted per week",40,y+20);
  role.hours.forEach((hours,i)=>box(hours,180+i*96,y+20));
  if(item.job_role==="manager") line(480,y+21,568);
  label("Preferred shifts or specific hours",40,y+39);
  line(206,y+40);
  label("Actual days and times available",40,y+58);
  interviewDays.forEach((day,i)=>{
    const x=40+i*76;
    pdf.setDrawColor("#A6B8CA").roundedRect(x,y+65,72,37,4,4);
    label(day.slice(0,3),x+6,y+79);
    line(x+6,y+94,x+66);
  });
  y+=116;
  if (questionSet==="readiness") {
    header("Before you wrap up",y);
    Object.values(interviewWrapUp).forEach((text,i)=>box(text,40+i*133,y+18));
    y+=39;
  }
  header("Record your recommendation",y);
  label("What did they say or do that supports your recommendation?",40,y+17);
  line(40,y+35);
  line(40,y+50);
  box("Recommend hire",40,y+69);
  box("Needs follow-up",218,y+69);
  box("Do not recommend",398,y+69);
  label("Next step",40,y+91);
  line(98,y+92);
  line(40,746);
  label("TEAM POWERS  /  INTERVIEW GUIDE",40,760,8);
  label("Private hiring notes",467,760,8);
  pdf.save(`DASH Interview Guide - ${role.label.replaceAll("/","-")}.pdf`);
}
