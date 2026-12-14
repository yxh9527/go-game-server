# All-agent tournament publication

Create an independent registered tournament for every currently existing agent from the platform admin page. Keep the original selected-agent create/edit workflow.

The platform web-api obtains target IDs from gp_agent. Match validates normal tournament configuration. Data-center creates independent gg_match rows plus the publication receipt in one transaction. A request ID with the same configuration reuses the original frozen targets/results. A changed configuration under the same request ID is rejected.

Frontend adds a creation-only publication selector, confirmation, durable retry identity in the open editor and visible per-agent results. All-agent creation opens signup immediately. It applies to agents existing at publication time. Later agents are handled by a new explicit publication or selected-agent creation.

Required delivery includes focused Go/Node/browser tests, frontend build, and documentation of the added manager schema and affected service updates.
