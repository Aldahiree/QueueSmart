

import { randomBytes, scryptSync } from 'node:crypto'
import { createDatabasePool } from '../src/database.js'

const PLAN = [
    { serviceName: 'Academic Advising', realMinutes: [7, 9, 8, 6, 10, 8, 7, 9, 8, 8, 7, 9] },
    { serviceName: 'Financial Aid', realMinutes: [24, 27, 25, 30, 26, 23, 28, 26, 25, 27, 24, 26] }
]

const DEMO_EMAIL = 'history.seed@queuesmart.local'

const pool = createDatabasePool()

async function demoUserId() {
    const [rows] = await pool.execute('SELECT id FROM UserCredentials WHERE email = ?', [DEMO_EMAIL])
    if (rows[0]) return rows[0].id

    const id = randomBytes(16).toString('hex')
    const salt = randomBytes(16).toString('hex')
    // random password nobody knows: this account only owns past queue entries
    const hash = scryptSync(randomBytes(32).toString('hex'), salt, 64).toString('hex')

    await pool.execute(
        `INSERT INTO UserCredentials (id, email, password_salt, password_hash, role)
         VALUES (?, ?, ?, ?, 'User')`,
        [id, DEMO_EMAIL, salt, hash]
    )
    await pool.execute(
        'INSERT INTO UserProfile (user_id, name) VALUES (?, ?)',
        [id, 'Past Visitor']
    )
    return id
}

try {
    const userId = await demoUserId()

    for (const [index, plan] of PLAN.entries()) {
        const [services] = await pool.execute('SELECT id FROM Service WHERE name = ?', [plan.serviceName])
        if (!services[0]) {
            console.log(`Skipping ${plan.serviceName}: service not found.`)
            continue
        }
        const serviceId = services[0].id

        // a session that opened (2 + index) days ago at 9:00 and is now closed
        const opened = new Date()
        opened.setDate(opened.getDate() - (2 + index))
        opened.setHours(9, 0, 0, 0)

        const [queue] = await pool.execute(
            `INSERT INTO Queue (service_id, status, created_at, closed_at)
             VALUES (?, 'closed', ?, ?)`,
            [serviceId, opened, new Date(opened.getTime() + 8 * 3600000)]
        )

        // everyone was in line at opening; each call comes realMinutes after the last
        let calledAt = opened.getTime() + 2 * 60000
        for (const minutes of [0, ...plan.realMinutes]) {
            calledAt += minutes * 60000
            await pool.execute(
                `INSERT INTO QueueEntry (queue_id, user_id, priority, status, joined_at, finished_at)
                 VALUES (?, ?, 0, 'served', ?, ?)`,
                [queue.insertId, userId, opened, new Date(calledAt)]
            )
        }

        console.log(`Added ${plan.realMinutes.length + 1} past visits for ${plan.serviceName}.`)
    }
} finally {
    await pool.end()
}
