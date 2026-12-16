import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { jsPDF } from "jspdf";
import ts from "typescript";
import { interviewDayBoundary, interviewLocalDay, interviewRoles } from "../src/lib/interviewGuide.ts";
import * as guide from "../src/lib/interviewGuide.ts";

test("interview answers saved on the original guide keep their question labels", () => {
  const saved = { answers: ["A saved answer"] };
  assert.equal(guide.interviewQuestionSet(saved), "original");
  assert.match(guide.interviewQuestions("csr",guide.interviewQuestionSet(saved))[0], /what would you bring to this role/);
  assert.equal(guide.interviewQuestionSet({}), "readiness");
  assert.ok(guide.interviewReadinessKeys("driver").includes("driving_requirements"));
  assert.ok(!guide.interviewReadinessKeys("csr").includes("driving_requirements"));
});

test("interview calendar groups appointments in Central time through both DST changes", () => {
  assert.equal(interviewDayBoundary("2027-03-14"),"2027-03-14T06:00:00.000Z");
  assert.equal(interviewDayBoundary("2027-03-14",true),"2027-03-15T05:00:00.000Z");
  assert.equal(interviewDayBoundary("2027-11-07"),"2027-11-07T05:00:00.000Z");
  assert.equal(interviewDayBoundary("2027-11-07",true),"2027-11-08T06:00:00.000Z");
  assert.equal(interviewLocalDay("2027-11-08T05:30:00Z"),"2027-11-07");
});

test("each scheduled role downloads a one-page DASH guide with its preferred hours", async () => {
  const rendered=[];
  function CapturePdf(options) {
    const pdf = new jsPDF(options);
    pdf.save = (name) => rendered.push({name,pages:pdf.getNumberOfPages(),output:pdf.output()});
    return pdf;
  }
  const context={exports:{},require:(name)=>name==="jspdf"?{jsPDF:CapturePdf}:guide};
  const source=readFileSync(new URL("../src/lib/interviewPdf.ts",import.meta.url),"utf8");
  vm.runInNewContext(ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText,context);
  for (const job_role of Object.keys(interviewRoles)) {
    await context.exports.downloadInterviewGuide({job_role,candidate_name:"Sample Candidate",interviewer_name:"Sample Interviewer",starts_at:"2027-01-20T21:00:00Z"},"Sample Store");
  }
  assert.equal(rendered.length,3);
  for (const document of rendered) {
    assert.equal(document.pages,1);
    assert.match(document.name,/^DASH Interview Guide/);
    assert.match(document.output,/We only hire GREAT people/);
    assert.match(document.output,/Hours wanted per week/);
    assert.match(document.output,/Actual days and times available/);
    assert.match(document.output,/Authorized to work in the U.S./);
    assert.match(document.output,/Reviewed pay/);
    assert.match(document.output,/Sample Candidate/);
  }
});
