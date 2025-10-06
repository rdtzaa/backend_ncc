const { app } = require('@azure/functions');
const { Pool } = require('pg');
const { BlobServiceClient } = require('@azure/storage-blob');

const pool = new Pool({
    user: process.env.DB_USER,
    host: process.env.DB_HOST,
    database: process.env.DB_NAME,
    password: process.env.DB_PASSWORD,
    port: process.env.DB_PORT,
    ssl: {
        rejectUnauthorized: false
    }
});

const blobServiceClient = BlobServiceClient.fromConnectionString(process.env.AZURE_STORAGE_CONNECTION_STRING);
const containerName = process.env.BLOB_CONTAINER_NAME;

async function uploadToBlob(buffer, fileName, mimeType) {
    try {
        const containerClient = blobServiceClient.getContainerClient(containerName);
        await containerClient.createIfNotExists({ access: 'blob' });
        const blobName = `${Date.now()}-${fileName}`;
        const blockBlobClient = containerClient.getBlockBlobClient(blobName);
        await blockBlobClient.upload(buffer, buffer.length, {
            blobHTTPHeaders: { blobContentType: mimeType }
        });
        return blockBlobClient.url;
    } catch (error) {
        throw new Error(`Blob upload failed: ${error.message}`);
    }
}

async function deleteFromBlob(blobUrl) {
    try {
        if (!blobUrl) return;
        const containerClient = blobServiceClient.getContainerClient(containerName);
        const blobName = blobUrl.split('/').pop();
        const blockBlobClient = containerClient.getBlockBlobClient(blobName);
        await blockBlobClient.deleteIfExists();
    } catch (error) {
        console.error('Error deleting blob:', error);
    }
}

app.http('httpTrigger1', {
    methods: ['GET', 'POST', 'PUT', 'DELETE'],
    authLevel: 'anonymous',
    handler: async (request, context) => {
        context.log(`Http function processed request for url "${request.url}"`);

        const client = await pool.connect();
        try {
            const method = request.method;

            if (method === 'GET') {
                const userId = request.query.get('id');
                if (userId) {
                    const result = await client.query('SELECT id, nama, foto_url FROM users WHERE id = $1', [userId]);
                    if (result.rows.length === 0) {
                        return { status: 404, body: JSON.stringify({ error: 'User tidak ditemukan' }) };
                    }
                    return { status: 200, body: JSON.stringify({ message: 'User berhasil ditemukan', data: result.rows[0] }) };
                } else {
                    const result = await client.query('SELECT id, nama, foto_url FROM users ORDER BY id ASC');
                    return { status: 200, body: JSON.stringify({ message: 'Semua user berhasil dimuat', total: result.rows.length, data: result.rows }) };
                }
            } else if (method === 'POST') {
                const contentType = request.headers.get('content-type') || '';
                let nama;
                let fotoUrl = null;

                if (contentType.includes('multipart/form-data')) {
                    const formData = await request.formData();
                    nama = formData.get('nama');
                    const fotoFile = formData.get('foto');
                    if (fotoFile && fotoFile.size > 0) {
                        const buffer = Buffer.from(await fotoFile.arrayBuffer());
                        fotoUrl = await uploadToBlob(buffer, fotoFile.name, fotoFile.type);
                    }
                } else {
                    const requestBody = await request.json();
                    nama = requestBody.nama;
                }

                if (!nama) {
                    return { status: 400, body: JSON.stringify({ error: 'Nama harus diisi' }) };
                }

                const result = await client.query(
                    'INSERT INTO users(nama, foto_url) VALUES($1, $2) RETURNING id, nama, foto_url',
                    [nama, fotoUrl]
                );
                return { status: 201, body: JSON.stringify({ message: 'User berhasil ditambahkan', data: result.rows[0] }) };

            } else if (method === 'PUT') {
                const userId = request.query.get('id');
                if (!userId) {
                    return { status: 400, body: JSON.stringify({ error: 'User ID harus diisi' }) };
                }

                const currentUserResult = await client.query('SELECT foto_url FROM users WHERE id = $1', [userId]);
                if (currentUserResult.rows.length === 0) {
                    return { status: 404, body: JSON.stringify({ error: 'User tidak ditemukan' }) };
                }

                const contentType = request.headers.get('content-type') || '';
                let nama;
                let fotoUrl = currentUserResult.rows[0].foto_url;

                if (contentType.includes('multipart/form-data')) {
                    const formData = await request.formData();
                    nama = formData.get('nama');
                    const fotoFile = formData.get('foto');
                    if (fotoFile && fotoFile.size > 0) {
                        if (fotoUrl) {
                            await deleteFromBlob(fotoUrl);
                        }
                        const buffer = Buffer.from(await fotoFile.arrayBuffer());
                        fotoUrl = await uploadToBlob(buffer, fotoFile.name, fotoFile.type);
                    }
                } else {
                    const requestBody = await request.json();
                    nama = requestBody.nama;
                }

                if (!nama) {
                    return { status: 400, body: JSON.stringify({ error: 'Nama harus diisi' }) };
                }

                const result = await client.query(
                    'UPDATE users SET nama = $1, foto_url = $2 WHERE id = $3 RETURNING id, nama, foto_url',
                    [nama, fotoUrl, userId]
                );
                return { status: 200, body: JSON.stringify({ message: 'User berhasil diupdate', data: result.rows[0] }) };

            } else if (method === 'DELETE') {
                const userId = request.query.get('id');
                if (!userId) {
                    return { status: 400, body: JSON.stringify({ error: 'User ID harus diisi' }) };
                }

                const result = await client.query('DELETE FROM users WHERE id = $1 RETURNING id, nama, foto_url', [userId]);

                if (result.rows.length === 0) {
                    return { status: 404, body: JSON.stringify({ error: 'User tidak ditemukan' }) };
                }

                if (result.rows[0].foto_url) {
                    await deleteFromBlob(result.rows[0].foto_url);
                }

                return { status: 200, body: JSON.stringify({ message: 'User berhasil dihapus', data: result.rows[0] }) };
            }

            return { status: 405, body: JSON.stringify({ error: 'Method not allowed' }) };

        } catch (error) {
            context.error('Database/Server error:', error);
            return {
                status: 500,
                jsonBody: {
                    error: 'Server error',
                    details: error.message
                }
            };
        } finally {
            if (client) {
                client.release();
            }
        }
    }
});