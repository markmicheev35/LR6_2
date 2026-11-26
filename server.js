
const express = require('express');
const { Pool } = require('pg');

const app = express();
const PORT = 3000;

const pool = new Pool({
    host: 'localhost',
    port: 5432,
    database: 'tasksdb',
    user: 'tasks_user',
    password: process.env.DB_PASSWORD || '12345'
});

app.use(express.json());

function sendError(res, status, message) {
    return res.status(status).json({ error: message });
}

function validateTitle(title) {
    if (typeof title !== 'string') {
        return 'Название задачи должно быть строкой';
    }

    const trimmedTitle = title.trim();

    if (trimmedTitle.length < 1 || trimmedTitle.length > 200) {
        return 'Название задачи должно содержать от 1 до 200 символов';
    }

    return null;
}

function validateId(id) {
    return /^[1-9]\d*$/.test(id);
}

// Проверка целого положительного числа из query-параметра
function parsePositiveInteger(value, defaultValue, maxValue = Number.MAX_SAFE_INTEGER) {
    if (value === undefined) return defaultValue;

    if (typeof value !== 'string' || !/^[1-9]\d*$/.test(value)) {
        return null;
    }

    const number = Number(value);

    if (!Number.isSafeInteger(number) || number > maxValue) {
        return null;
    }

    return number;
}

app.get('/apihealth', (req, res) => {
    res.json({ status: 'OK' });
});

// GET /api/tasks — поиск, фильтрация и пагинация
app.get('/api/tasks', async (req, res) => {
    try {
        const { q, status = 'all' } = req.query;

        if (q !== undefined && typeof q !== 'string') {
            return sendError(res, 400, 'Некорректное значение параметра q');
        }

        if (!['all', 'active', 'completed'].includes(status)) {
            return sendError(res, 400, 'Некорректное значение параметра status');
        }

        const page = parsePositiveInteger(req.query.page, 1);
        const limit = parsePositiveInteger(req.query.limit, 10, 50);

        if (page === null) {
            return sendError(res, 400, 'Параметр page должен быть целым числом от 1');
        }

        if (limit === null) {
            return sendError(res, 400, 'Параметр limit должен быть целым числом от 1 до 50');
        }

        const conditions = [];
        const values = [];

        const search = (q || '').trim();

        if (search) {
            const escapedSearch = search.replace(/[\\%_]/g, '\\$&');

            values.push(`%${escapedSearch}%`);

            conditions.push(
                `title ILIKE $${values.length} ESCAPE E'\\\\'`
            );
        }

        if (status === 'active') {
            conditions.push('completed = FALSE');
        } else if (status === 'completed') {
            conditions.push('completed = TRUE');
        }

        const whereClause = conditions.length
            ? `WHERE ${conditions.join(' AND ')}`
            : '';

        // Сначала считаем все совпадения без пагинации
        const countResult = await pool.query(
            `SELECT COUNT(*)::int AS total
             FROM tasks
             ${whereClause}`,
            values
        );

        const total = countResult.rows[0].total;

        const totalPages = total === 0
            ? 0
            : Math.ceil(total / limit);

        const offset = (page - 1) * limit;

        // Получаем только записи нужной страницы
        const pageValues = [...values, limit, offset];

        const itemsResult = await pool.query(
            `SELECT *
             FROM tasks
             ${whereClause}
             ORDER BY created_at DESC, id DESC
             LIMIT $${values.length + 1}
             OFFSET $${values.length + 2}`,
            pageValues
        );

        res.json({
            items: itemsResult.rows,
            page,
            limit,
            total,
            total_pages: totalPages
        });

    } catch (error) {
        console.error(error);
        return sendError(res, 500, 'Ошибка получения задач');
    }
});

// POST /api/tasks
app.post('/api/tasks', async (req, res) => {
    try {
        const body = req.body;

        if (!body || typeof body !== 'object' || Array.isArray(body)) {
            return sendError(res, 400, 'Некорректные данные');
        }

        const allowedFields = ['title', 'completed'];

        if (Object.keys(body).some(key => !allowedFields.includes(key))) {
            return sendError(res, 400, 'Неизвестное поле');
        }

        const titleError = validateTitle(body.title);

        if (titleError) {
            return sendError(res, 400, titleError);
        }

        let completed = false;

        if (Object.prototype.hasOwnProperty.call(body, 'completed')) {
            if (typeof body.completed !== 'boolean') {
                return sendError(
                    res,
                    400,
                    'Поле completed должно иметь логическое значение'
                );
            }

            completed = body.completed;
        }

        const result = await pool.query(
            `INSERT INTO tasks (title, completed)
             VALUES ($1, $2)
             RETURNING *`,
            [body.title.trim(), completed]
        );

        res.status(201).json(result.rows[0]);

    } catch (error) {
        console.error(error);
        return sendError(res, 500, 'Ошибка добавления задачи');
    }
});

// PATCH /api/tasks/:id
app.patch('/api/tasks/:id', async (req, res) => {
    try {
        const id = req.params.id;
        const body = req.body;

        if (!validateId(id)) {
            return sendError(res, 400, 'Некорректный ID задачи');
        }

        if (!body || typeof body !== 'object' || Array.isArray(body)) {
            return sendError(res, 400, 'Некорректные данные');
        }

        const allowedFields = ['title', 'completed'];
        const keys = Object.keys(body);

        if (
            keys.length === 0 ||
            keys.some(key => !allowedFields.includes(key))
        ) {
            return sendError(res, 400, 'Некорректные данные для изменения');
        }

        const hasTitle = Object.prototype.hasOwnProperty.call(body, 'title');
        const hasCompleted = Object.prototype.hasOwnProperty.call(body, 'completed');

        if (hasTitle) {
            const titleError = validateTitle(body.title);

            if (titleError) {
                return sendError(res, 400, titleError);
            }
        }

        if (hasCompleted && typeof body.completed !== 'boolean') {
            return sendError(
                res,
                400,
                'Поле completed должно иметь логическое значение'
            );
        }

        const fields = [];
        const values = [];

        if (hasTitle) {
            values.push(body.title.trim());
            fields.push(`title = $${values.length}`);
        }

        if (hasCompleted) {
            values.push(body.completed);
            fields.push(`completed = $${values.length}`);
        }

        values.push(Number(id));

        const result = await pool.query(
            `UPDATE tasks
             SET ${fields.join(', ')}
             WHERE id = $${values.length}
             RETURNING *`,
            values
        );

        if (result.rows.length === 0) {
            return sendError(res, 404, 'Задача не найдена');
        }

        res.json(result.rows[0]);

    } catch (error) {
        console.error(error);
        return sendError(res, 500, 'Ошибка изменения задачи');
    }
});

// DELETE /api/tasks/:id
app.delete('/api/tasks/:id', async (req, res) => {
    try {
        const id = req.params.id;

        if (!validateId(id)) {
            return sendError(res, 400, 'Некорректный ID задачи');
        }

        const result = await pool.query(
            'DELETE FROM tasks WHERE id = $1 RETURNING *',
            [Number(id)]
        );

        if (result.rows.length === 0) {
            return sendError(res, 404, 'Задача не найдена');
        }

        res.json({
            message: 'Задача успешно удалена',
            task: result.rows[0]
        });

    } catch (error) {
        console.error(error);
        return sendError(res, 500, 'Ошибка удаления задачи');
    }
});

// Несуществующие маршруты
app.use((req, res) => {
    return sendError(res, 404, 'Маршрут не найден');
});

// Ошибки JSON и сервера
app.use((err, req, res, next) => {
    if (err.type === 'entity.parse.failed') {
        return sendError(res, 400, 'Некорректный формат JSON');
    }

    console.error(err);
    return sendError(res, 500, 'Внутренняя ошибка сервера');
});

pool.query('SELECT 1')
    .then(() => {
        console.log('PostgreSQL connected');

        app.listen(PORT, '127.0.0.1', () => {
            console.log('Server started on port 3000');
        });
    })
    .catch(error => {
        console.error('Database connection error:', error.message);
        process.exit(1);
    });
