import mysql from "mysql2/promise";

export function databaseConfig(env = process.env) {
    function required(key) {
        const value = env[key];
        if (typeof value !== "string" || !value.trim()) {
            throw new Error(`Missing ${key}`);
        }
        return value;
    }

    function positiveInteger(key, max) {
        const value = required(key);
        if (!/^[1-9]\d*$/.test(value) || Number(value) > max) {
            throw new Error(`Invalid ${key}`);
        }
        return Number(value);
    }

    return {
        host: required("DB_HOST").trim(),
        port: positiveInteger("DB_PORT", 65535),
        user: required("DB_USER").trim(),
        password: required("DB_PASSWORD"),
        database: required("DB_NAME").trim(),
        connectionLimit: positiveInteger("DB_CONNECTION_LIMIT", 100),
        connectTimeout: 5000,
        waitForConnections: false,
        charset: "utf8mb4",
        supportBigNumbers: true,
        bigNumberStrings: true
    };
}

let pool;

export function getPool(config) {
    if (pool && config) throw new Error("Database pool already initialized");
    pool ??= mysql.createPool(config ?? databaseConfig());
    return pool;
}

export async function verifyConnection() {
    const connection = await getPool().getConnection();
    try {
        await connection.query({ sql: "SELECT 1", timeout: 5000 });
    } finally {
        connection.release();
    }
}

export async function closePool() {
    const current = pool;
    pool = undefined;
    await current?.end();
}
