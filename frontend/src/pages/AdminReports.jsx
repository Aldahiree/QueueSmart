import { useEffect, useState } from 'react'
import { getReport } from '../api/reports'
import './AdminReports.css'

const CSV_COLUMNS = [
  ['date', 'Date'],
  ['customerName', 'Customer'],
  ['serviceName', 'Service'],
  ['serviceDescription', 'Service details'],
  ['outcome', 'Queue activity'],
  ['waitMinutes', 'Wait time (minutes)'],
]

function csvCell(value) {
  const text = value === null || value === undefined ? '' : String(value)
  const safeText = /^[=+\-@\t\r]/.test(text) ? `'${text}` : text
  return `"${safeText.replaceAll('"', '""')}"`
}

function downloadCsv(entries) {
  const rows = [
    CSV_COLUMNS.map(([, heading]) => csvCell(heading)).join(','),
    ...entries.map((entry) => CSV_COLUMNS
      .map(([key]) => csvCell(key === 'waitMinutes' && entry[key] !== null
        ? entry[key].toFixed(1)
        : entry[key]))
      .join(',')),
  ]
  const blob = new Blob([`\uFEFF${rows.join('\r\n')}`], { type: 'text/csv;charset=utf-8' })
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = 'queuesmart-report.csv'
  document.body.append(link)
  link.click()
  link.remove()
  window.setTimeout(() => URL.revokeObjectURL(url), 0)
}

function formatDateTime(value) {
  return new Date(value).toLocaleString()
}

export default function AdminReports({ token }) {
  const [report, setReport] = useState({ entries: [], services: [], totals: {} })
  const [fromDate, setFromDate] = useState('')
  const [toDate, setToDate] = useState('')
  const [serviceId, setServiceId] = useState('')
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')

  useEffect(() => {
    let active = true
    getReport(token, { fromDate, toDate, serviceId })
      .then((data) => {
        if (active) setReport(data)
      })
      .catch((requestError) => {
        if (active) setError(requestError.message || 'Could not load the report.')
      })
      .finally(() => {
        if (active) setLoading(false)
      })

    return () => {
      active = false
    }
  }, [token, fromDate, toDate, serviceId])

  const today = new Date().toISOString().slice(0, 10)
  const invalidDateRange = fromDate && toDate && fromDate > toDate

  function prepareFilterChange() {
    setLoading(true)
    setError('')
  }

  return (
    <div className="admin-reports">
      <header className="reports-header">
        <div>
          <h1>Administrator Reports</h1>
          <p>Review queue participation and service performance.</p>
        </div>
        <button
          type="button"
          onClick={() => downloadCsv(report.entries)}
          disabled={loading || report.entries.length === 0 || Boolean(invalidDateRange)}
        >
          Export CSV
        </button>
      </header>

      <section className="report-filters" aria-label="Filter report">
        <div>
          <label htmlFor="report-from-date">From date</label>
          <input
            id="report-from-date"
            type="date"
            max={today}
            value={fromDate}
            onChange={(event) => {
              prepareFilterChange()
              setFromDate(event.target.value)
            }}
          />
        </div>
        <div>
          <label htmlFor="report-to-date">To date</label>
          <input
            id="report-to-date"
            type="date"
            max={today}
            value={toDate}
            onChange={(event) => {
              prepareFilterChange()
              setToDate(event.target.value)
            }}
          />
        </div>
        <div>
          <label htmlFor="report-service">Service</label>
          <select
            id="report-service"
            value={serviceId}
            onChange={(event) => {
              prepareFilterChange()
              setServiceId(event.target.value)
            }}
          >
            <option value="">All services</option>
            {report.services.map((service) => (
              <option key={service.id} value={service.id}>{service.name}</option>
            ))}
          </select>
        </div>
        <button
          type="button"
          onClick={() => {
            prepareFilterChange()
            setFromDate('')
            setToDate('')
            setServiceId('')
          }}
        >
          Clear filters
        </button>
      </section>

      {invalidDateRange && (
        <p className="reports-error" role="alert">From date cannot be after the to date.</p>
      )}
      {error && <p className="reports-error" role="alert">{error}</p>}

      <section className="report-statistics" aria-label="Report statistics">
        <article>
          <span>Total users served</span>
          <strong>{report.totals.totalUsersServed ?? 0}</strong>
        </article>
        <article>
          <span>Average wait time</span>
          <strong>
            {report.totals.averageWaitMinutes === null || report.totals.averageWaitMinutes === undefined
              ? '—'
              : `${report.totals.averageWaitMinutes.toFixed(1)} min`}
          </strong>
        </article>
        <article>
          <span>Queue activity records</span>
          <strong>{report.totals.participationCount ?? 0}</strong>
        </article>
      </section>

      <section className="reports-table-section" aria-label="Customer queue participation">
        <h2>Customer queue participation</h2>
        {loading ? (
          <p>Loading report...</p>
        ) : report.entries.length === 0 ? (
          <p>No queue activity matches these filters.</p>
        ) : (
          <div className="reports-table-wrapper">
            <table className="reports-table">
              <thead>
                <tr>
                  <th scope="col">Date and time</th>
                  <th scope="col">Customer</th>
                  <th scope="col">Service</th>
                  <th scope="col">Service details</th>
                  <th scope="col">Queue activity</th>
                  <th scope="col">Wait time</th>
                </tr>
              </thead>
              <tbody>
                {report.entries.map((entry) => (
                  <tr key={entry.id}>
                    <td>{formatDateTime(entry.createdAt)}</td>
                    <td>{entry.customerName}</td>
                    <td>{entry.serviceName}</td>
                    <td>
                      {entry.serviceDescription}
                      {entry.serviceDuration ? ` (${entry.serviceDuration} min expected)` : ''}
                    </td>
                    <td>{entry.outcome}</td>
                    <td>{entry.waitMinutes === null ? '—' : `${entry.waitMinutes.toFixed(1)} min`}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  )
}
