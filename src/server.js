import express from "express";
import axios from "axios";
import dotenv from "dotenv";
import { Parser } from "json2csv";

dotenv.config();

const app = express();
app.use(express.json());

const PORT = process.env.PORT || 3000;
const KLAVIYO_API_KEY = process.env.KLAVIYO_PRIVATE_API_KEY;
let cachedAccountName = null;

if (!KLAVIYO_API_KEY) {
	console.warn("KLAVIYO_PRIVATE_API_KEY not set. Set it in .env");
}

// Health check
app.get("/health", (_req, res) => {
	res.json({ status: "ok" });
});

// GET /metrics/csv
// Uses the default payload so it can be called directly from the browser
app.get("/metrics/csv", async (_req, res) => {
    try {
        const filename = await buildCsvFilename();
        const defaultBody = {
            data: {
                type: "metric-aggregate",
                attributes: {
                    metric_id: "UqEeu4",
                    measurements: ["count"],
                    interval: "day",
                    page_size: 10000,
                    by: ["Message Name", "Message Type", "To Phone Region", "Segment Count"],
                    filter: [
                        "greater-or-equal(datetime,2025-06-01T00:00:00)",
                        "less-than(datetime,2025-10-15T00:00:00)",
                    ],
                    timezone: "UTC",
                },
            },
        };

        const resp = await axios.post(
            "https://a.klaviyo.com/api/metric-aggregates",
            defaultBody,
            {
                headers: {
                    Authorization: `Klaviyo-API-Key ${KLAVIYO_API_KEY}`,
                    Accept: "application/json",
                    "Content-Type": "application/json",
                    Revision: "2025-07-15",
                },
            }
        );

        const rows = mapToCsvRows(resp.data);
        const parser = new Parser({
            fields: [
                "Date",
                "Message Name",
                "Message Type",
                "To Phone Region",
                "Segment Count",
                "Message Count",
            ],
        });
        const csv = parser.parse(rows);

        res.setHeader("Content-Type", "text/csv");
        res.setHeader("Content-Disposition", `attachment; filename="${filename}"`);
        return res.status(200).send(csv);
    } catch (err) {
        const status = err.response?.status || 500;
        const detail = err.response?.data || { message: err.message };
        return res.status(status).json({ error: detail });
    }
});

// POST /metrics/csv
// Optionally accept JSON body to override default payload
app.post("/metrics/csv", async (req, res) => {
	try {
		const filename = await buildCsvFilename();
		const defaultBody = {
			data: {
				type: "metric-aggregate",
				attributes: {
					metric_id: "UqEeu4",
					measurements: ["count"],
					interval: "day",
					page_size: 10000,
                    by: ["Message Name", "Message Type", "To Phone Region", "Segment Count"],
					filter: [
						"greater-or-equal(datetime,2025-06-01T00:00:00)",
						"less-than(datetime,2025-10-15T00:00:00)",
					],
					timezone: "UTC",
				},
			},
		};

		const requestBody = Object.keys(req.body || {}).length ? req.body : defaultBody;

		const resp = await axios.post(
			"https://a.klaviyo.com/api/metric-aggregates",
			requestBody,
			{
				headers: {
					Authorization: `Klaviyo-API-Key ${KLAVIYO_API_KEY}`,
					Accept: "application/json",
					"Content-Type": "application/json",
					Revision: "2025-07-15",
				},
			}
		);

        // Transform Klaviyo response to fixed CSV schema
        const rows = mapToCsvRows(resp.data);

        const parser = new Parser({
            fields: [
                "Date",
                "Message Name",
                "Message Type",
                "To Phone Region",
                "Segment Count",
                "Message Count",
            ],
        });
        const csv = parser.parse(rows);

		res.setHeader("Content-Type", "text/csv");
		res.setHeader("Content-Disposition", `attachment; filename=\"${filename}\"`);
		return res.status(200).send(csv);
	} catch (err) {
		const status = err.response?.status || 500;
		const detail = err.response?.data || { message: err.message };
		return res.status(status).json({ error: detail });
	}
});

function normalizeMetricAggregate(apiResponse) {
	// Klaviyo format can vary; we try to cover common shapes.
	// Example patterns:
	// - data: { type, id, attributes: { data: [{ measurement, value, group, datetime }], ... } }
	// - data: [{ attributes: { measurements: { count: 123 }, datetime, ... }, ... }]
	const data = apiResponse?.data;
	if (!data) return [];

	// If data is array of buckets
	if (Array.isArray(data)) {
		return data.map((item) => flattenAttributes(item.attributes || {}));
	}

	// If single object with attributes.data array
	if (data?.attributes?.data && Array.isArray(data.attributes.data)) {
		return data.attributes.data.map((bucket) => {
			return flattenAttributes({ ...bucket, ...(data.attributes?.group || {}) });
		});
	}

	// Fallback: flatten top-level attributes
	if (data?.attributes) {
		return [flattenAttributes(data.attributes)];
	}

	return [];
}

function flattenAttributes(obj) {
	const flat = {};

	function recurse(cur, prefix = "") {
		if (cur && typeof cur === "object" && !Array.isArray(cur)) {
			for (const [k, v] of Object.entries(cur)) {
				recurse(v, prefix ? `${prefix}.${k}` : k);
			}
		} else if (Array.isArray(cur)) {
			flat[prefix] = JSON.stringify(cur);
		} else {
			flat[prefix] = cur;
		}
	}

	recurse(obj);
	return flat;
}

function mapToCsvRows(apiResponse) {
    const rows = [];
    const root = apiResponse?.data;
    if (!root) return rows;

    // Case: time series with dates + grouped series (counts per date)
    const dates = root?.attributes?.dates;
    const series = root?.attributes?.data;
    if (Array.isArray(dates) && Array.isArray(series)) {
        const dimNames = Array.isArray(root.attributes?.dimensions)
            ? root.attributes.dimensions
            : ["Message Name", "Message Type", "To Phone Region", "Segment Count"];

        for (const bucket of series) {
            const group = extractGroup(dimNames, bucket) || {};
            const counts = Array.isArray(bucket?.measurements?.count)
                ? bucket.measurements.count
                : [];

            for (let i = 0; i < dates.length; i++) {
                rows.push({
                    Date: dates[i] ?? null,
                    "Message Name": group["Message Name"] ?? null,
                    "Message Type": group["Message Type"] ?? null,
                    "To Phone Region": group["To Phone Region"] ?? null,
                    "Segment Count": group["Segment Count"] ?? null,
                    "Message Count": counts[i] ?? null,
                });
            }
        }
        return rows;
    }

    // Case: attributes.data array of buckets (one datetime per bucket)
    if (root?.attributes?.data && Array.isArray(root.attributes.data)) {
        for (const bucket of root.attributes.data) {
            const group = bucket.group || {};
            rows.push({
                Date: bucket.datetime ?? null,
                "Message Name": group["Message Name"] ?? null,
                "Message Type": group["Message Type"] ?? null,
                "To Phone Region": group["To Phone Region"] ?? null,
                "Segment Count": group["Segment Count"] ?? null,
                "Message Count": bucket.measurements?.count ?? null,
            });
        }
        return rows;
    }

    // Case: array of items at data level
    if (Array.isArray(root)) {
        for (const item of root) {
            const attrs = item?.attributes || {};
            const group = attrs.group || {};
            rows.push({
                Date: attrs.datetime ?? null,
                "Message Name": group["Message Name"] ?? null,
                "Message Type": group["Message Type"] ?? null,
                "To Phone Region": group["To Phone Region"] ?? null,
                "Segment Count": group["Segment Count"] ?? null,
                "Message Count": attrs.measurements?.count ?? null,
            });
        }
        return rows;
    }

    // Fallback: try flatten and pick fields if present
    const flat = flattenAttributes(root.attributes || {});
    rows.push({
        Date: flat.datetime ?? null,
        "Message Name": flat["group.Message Name"] ?? null,
        "Message Type": flat["group.Message Type"] ?? null,
        "To Phone Region": flat["group.To Phone Region"] ?? null,
        "Segment Count": flat["group.Segment Count"] ?? null,
        "Message Count": flat["measurements.count"] ?? null,
    });
    return rows;
}

function extractGroup(dimNames, bucket) {
    if (bucket && bucket.group && typeof bucket.group === "object") {
        return bucket.group;
    }
    const values = bucket?.dimension_values || bucket?.dimensions || bucket?.groups;
    if (Array.isArray(dimNames) && Array.isArray(values)) {
        const g = {};
        for (let i = 0; i < dimNames.length; i++) {
            g[dimNames[i]] = values[i];
        }
        return g;
    }
    return {};
}

async function buildCsvFilename() {
	const accountName = await resolveAccountName();
	const safeAccount = sanitizeForFilename(accountName || "Account");
	const timestamp = formatLocalIsoOffset(new Date());
	return `SMS_SPEND_${safeAccount}_${timestamp}.csv`;
}

async function resolveAccountName() {
    if (cachedAccountName) return cachedAccountName;

    // Mapping via simple CSV-style: key=name,key2=name2
    const mapCsv = process.env.ACCOUNT_NAME_MAP;
    if (mapCsv) {
        const entries = mapCsv.split(",").map((p) => p.trim()).filter(Boolean);
        for (const entry of entries) {
            const idx = entry.indexOf("=");
            if (idx > 0) {
                const key = entry.slice(0, idx).trim();
                const value = entry.slice(idx + 1).trim();
                if (key === KLAVIYO_API_KEY && value) {
                    cachedAccountName = value;
                    return cachedAccountName;
                }
            }
        }
    }

    return "Account";
}

function sanitizeForFilename(value) {
	return String(value)
		.replace(/[^\w.-]+/g, "_")
		.replace(/_+/g, "_")
		.replace(/^_+|_+$/g, "")
		.substring(0, 80);
}

function formatLocalIsoOffset(date) {
    const pad2 = (n) => String(n).padStart(2, "0");
    const year = date.getFullYear();
    const month = pad2(date.getMonth() + 1);
    const day = pad2(date.getDate());
    const hours = pad2(date.getHours());
    const minutes = pad2(date.getMinutes());
    const seconds = pad2(date.getSeconds());
    // Local ISO-like string without timezone offset (YYYY-MM-DDTHH:mm:ss)
    return `${year}-${month}-${day}T${hours}:${minutes}:${seconds}`;
}

app.listen(PORT, () => {
	console.log(`Server listening on http://localhost:${PORT}`);
});

