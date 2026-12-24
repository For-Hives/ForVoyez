const { Client } = require('pg')

async function checkDatabaseConnection() {
	const client = new Client({ connectionString: process.env.DATABASE_URL })

	try {
		await client.connect()
		await client.query('SELECT 1')
		process.stdout.write('Connected to the database successfully' + '\n')
	} catch (error) {
		console.error('Failed to connect to the database:', error)
		process.exitCode = 1
	} finally {
		await client.end()
	}
}

checkDatabaseConnection()
