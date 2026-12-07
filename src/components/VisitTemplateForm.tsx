import { Check, XCircle } from "lucide-react";

import { type TemplateData, type VisitTemplateSection } from "../../supabase/functions/_shared/visitTemplates";
export { templateCompletion, templateForVisit, visitTemplates, type TemplateData, type TemplateField } from "../../supabase/functions/_shared/visitTemplates";

export function VisitTemplateSectionForm({ section, data, onChange, disabled }: { section: VisitTemplateSection; data: TemplateData; onChange: (key: string, value: string) => void; disabled?: boolean }) {
  const columns = section.columns;
  if (columns) {
    return <section className="visit-template-section">
      {section.intro && <p className="visit-template-intro">{section.intro}</p>}
      <div className="responsive-table visit-template-table">
        <table aria-label={section.label}>
          <thead><tr>{columns.map(column => <th scope="col" key={column}>{column}</th>)}</tr></thead>
          <tbody>{Array.from({ length: section.fields.length / columns.length }, (_, row) => {
            const offset = row * columns.length;
            return <tr key={section.fields[offset].key}>{section.fields.slice(offset, offset + columns.length).map((field, index) => (
              <td key={field.key}>
                {field.options ? <select aria-label={field.label} value={data[field.key] ?? ""} onChange={event => onChange(field.key, event.target.value)} disabled={disabled}>
                  <option value="">—</option>
                  {field.options.map(option => <option key={option}>{option}</option>)}
                </select> : <input aria-label={field.label} inputMode={index === 0 ? "text" : "decimal"} value={data[field.key] ?? ""} onChange={event => onChange(field.key, event.target.value)} disabled={disabled}/>}
              </td>
            ))}</tr>;
          })}</tbody>
        </table>
      </div>
    </section>;
  }
  return <section className="visit-template-section">
    {section.intro && <p className="visit-template-intro">{section.intro}</p>}
    <div className="visit-template-fields">{section.fields.map((field) => <label key={field.key} className={field.type === "textarea" ? "wide" : ""}>
      <span>{field.label}</span>
      {field.helper && <small>{field.helper}</small>}
      {field.type === "textarea" ? <textarea rows={4} value={data[field.key] ?? ""} placeholder={field.placeholder} onChange={(event) => onChange(field.key, event.target.value)} disabled={disabled} />
        : field.type === "choice" || field.type === "rating" ? <div className="visit-template-options" role="group" aria-label={field.label}>{field.options?.map((option) => <button type="button" key={option} className={data[field.key] === option ? "selected" : ""} onClick={() => onChange(field.key, option)} disabled={disabled}>{/^yes$/i.test(option) && <Check size={14}/>} {/^no$/i.test(option) && <XCircle size={14}/>} {option}</button>)}</div>
        : <input type={field.type === "time" || field.type === "date" ? field.type : "text"} value={data[field.key] ?? ""} placeholder={field.placeholder} onChange={(event) => onChange(field.key, event.target.value)} disabled={disabled} />}
    </label>)}</div>
  </section>;
}
