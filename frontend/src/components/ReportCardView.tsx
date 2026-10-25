/**
 * One report card, as a parent reads it.
 *
 * A TERM card (JHS, SHS) leads with the average and the class position; a
 * SEMESTER card (University) with the GPA and CGPA. The card is a snapshot
 * taken at publication, so everything here is printed as the API sends it:
 * nothing is recomputed in the browser.
 */

import type { Schemas } from '../api/client';
import { formatDate, fullName, periodLabel, position, score } from '../lib/format';
import { Badge, Button } from './ui';

/** A staff member's view of a card, or a parent's or pupil's (no internal ids). */
type Card = Schemas['ReportCardOut'] | Schemas['PublicReportCardOut'];

export function ReportCardView({ card, showStatus = false }: { card: Card; showStatus?: boolean }) {
  const semester = card.periodType === 'SEMESTER';
  const heading = [card.periodName ?? `${periodLabel(card.periodType)} report`, card.academicYearName]
    .filter(Boolean)
    .join(' · ');

  return (
    <article className="rounded-lg bg-white shadow-sm ring-1 ring-slate-200 print:shadow-none print:ring-0">
      <header className="flex flex-wrap items-start justify-between gap-4 border-b border-slate-200 p-5">
        <div>
          <p className="text-xs font-semibold uppercase tracking-wide text-brand-700">{heading}</p>
          <h2 className="mt-1 text-2xl font-semibold text-slate-900">{fullName(card.student)}</h2>
          <p className="mt-1 text-sm text-slate-600">
            {[card.levelName, card.className, card.student.admissionNumber].filter(Boolean).join(' · ')}
          </p>
          {card.version > 1 && (
            <p className="mt-2 text-xs font-medium text-sky-800">
              Version {card.version}: reissued {formatDate(card.publishedAt)} after a mark was corrected.
            </p>
          )}
        </div>
        <div className="flex items-center gap-2">
          {showStatus && <Badge status={card.status} />}
          <Button variant="secondary" className="no-print" onClick={() => window.print()}>
            Print
          </Button>
        </div>
      </header>

      <dl className="grid grid-cols-2 gap-px bg-slate-200 sm:grid-cols-4">
        {semester ? (
          <>
            <Stat label="Semester GPA" value={score(card.semesterGpa)} />
            <Stat label="CGPA" value={score(card.cgpa)} />
            <Stat
              label="Credits earned"
              value={`${score(card.semesterCreditsEarned)} of ${score(card.semesterCreditsAttempted)}`}
            />
            <Stat label="Cumulative credits" value={score(card.cumulativeCredits)} />
          </>
        ) : (
          <>
            <Stat label="Average" value={score(card.overallAverage)} />
            <Stat
              label="Position in class"
              value={
                card.overallPosition
                  ? `${position(card.overallPosition, card.positionTied)} of ${card.classSize ?? '—'}`
                  : '—'
              }
            />
            <Stat label="Subjects" value={String(card.subjectsCount)} />
            <Stat label="Total" value={score(card.totalScoreSum)} />
          </>
        )}
      </dl>

      <div className="overflow-x-auto">
        <table className="min-w-full divide-y divide-slate-200 text-sm">
          <thead className="bg-slate-50 text-left text-xs font-semibold uppercase tracking-wide text-slate-600">
            <tr>
              <th className="px-4 py-2.5">Subject</th>
              <th className="px-4 py-2.5">Made up of</th>
              <th className="px-4 py-2.5 text-right">Score</th>
              <th className="px-4 py-2.5">Grade</th>
              <th className="px-4 py-2.5">Position</th>
              <th className="px-4 py-2.5 text-right">Class average</th>
              <th className="px-4 py-2.5 text-right">Highest</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {card.lines.map((line) => (
              <tr key={line.courseCode} className="align-top">
                <td className="px-4 py-3">
                  <p className="font-medium text-slate-900">{line.courseName}</p>
                  <p className="text-xs text-slate-500">
                    {line.courseCode}
                    {line.teacherName ? ` · ${line.teacherName}` : ''}
                    {semester && line.creditHours ? ` · ${score(line.creditHours)} credits` : ''}
                  </p>
                  {line.teacherRemark && <p className="mt-1 text-xs italic text-slate-600">“{line.teacherRemark}”</p>}
                </td>
                <td className="px-4 py-3 text-xs text-slate-600">
                  {line.components.map((c) => (
                    <div key={c.componentCode}>
                      {c.componentName}:{' '}
                      {c.specialCode ? (
                        <Badge status={c.specialCode} />
                      ) : (
                        <>
                          {score(c.rawScore)}/{score(c.maxRawScore)}
                          <span className="text-slate-400"> → {score(c.weightedScore)} of {score(c.weightPercent)}</span>
                        </>
                      )}
                    </div>
                  ))}
                </td>
                <td className="px-4 py-3 text-right text-base font-semibold text-slate-900">{score(line.totalScore)}</td>
                <td className="px-4 py-3">
                  {line.gradeLabel ? (
                    <span className={`font-semibold ${line.isPass === false ? 'text-red-700' : 'text-slate-900'}`}>
                      {line.gradeLabel}
                    </span>
                  ) : (
                    '—'
                  )}
                </td>
                <td className="px-4 py-3 whitespace-nowrap">
                  {line.position ? `${position(line.position, line.positionTied)} of ${line.classSize}` : '—'}
                </td>
                <td className="px-4 py-3 text-right">{score(line.classAverage)}</td>
                <td className="px-4 py-3 text-right">
                  {line.classHighest === null || line.classHighest === undefined ? (
                    <span title="Not shown for a class this small: it would identify one pupil.">—</span>
                  ) : (
                    score(line.classHighest)
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {(card.classTeacherRemark || card.headRemark || card.conduct || card.attitude || card.interest) && (
        <footer className="grid gap-4 border-t border-slate-200 p-5 text-sm sm:grid-cols-2">
          {card.conduct && <Remark label="Conduct" text={card.conduct} />}
          {card.attitude && <Remark label="Attitude" text={card.attitude} />}
          {card.interest && <Remark label="Interest" text={card.interest} />}
          {card.classTeacherRemark && <Remark label="Class teacher" text={card.classTeacherRemark} />}
          {card.headRemark && <Remark label="Head" text={card.headRemark} />}
        </footer>
      )}
    </article>
  );
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div className="bg-white px-5 py-4">
      <dt className="text-xs font-medium uppercase tracking-wide text-slate-500">{label}</dt>
      <dd className="mt-1 text-xl font-semibold text-slate-900">{value}</dd>
    </div>
  );
}

function Remark({ label, text }: { label: string; text: string }) {
  return (
    <div>
      <p className="text-xs font-semibold uppercase tracking-wide text-slate-500">{label}</p>
      <p className="mt-1 text-slate-800">{text}</p>
    </div>
  );
}
