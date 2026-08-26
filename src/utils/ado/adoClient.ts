import { XMLParser } from 'fast-xml-parser';

export interface AdoConfig {
  organization: string;
  project: string;
  pat: string;
}

export interface AdoTestStep {
  action: string;
  expected: string;
}

export interface AdoTestCase {
  id: number;
  title: string;
  steps: AdoTestStep[];
}

export interface AdoTestSuite {
  id: number;
  name: string;
}

const API_VERSION = '7.1';

function stripHtml(value: string): string {
  return value.replace(/<[^>]*>/g, '').trim();
}

/** Thin wrapper around the Azure DevOps REST API (Test Plans + Work Items). */
export class AdoClient {
  private readonly baseUrl: string;
  private readonly authHeader: string;

  constructor(private readonly config: AdoConfig) {
    this.baseUrl = `https://dev.azure.com/${config.organization}/${config.project}/_apis`;
    this.authHeader = `Basic ${Buffer.from(`:${config.pat}`).toString('base64')}`;
  }

  private async getJson<T>(url: string): Promise<T> {
    const response = await fetch(url, {
      headers: { Authorization: this.authHeader, Accept: 'application/json' },
    });

    if (!response.ok) {
      throw new Error(`ADO request failed (${response.status} ${response.statusText}): ${url}`);
    }

    return response.json() as Promise<T>;
  }

  async getSuites(planId: number): Promise<AdoTestSuite[]> {
    const data = await this.getJson<{ value: AdoTestSuite[] }>(
      `${this.baseUrl}/testplan/Plans/${planId}/suites?api-version=${API_VERSION}`,
    );
    return data.value;
  }

  async getTestCaseIds(planId: number, suiteId: number): Promise<number[]> {
    const data = await this.getJson<{ value: Array<{ workItem: { id: number } }> }>(
      `${this.baseUrl}/testplan/Plans/${planId}/Suites/${suiteId}/TestCase?api-version=${API_VERSION}`,
    );
    return data.value.map((entry) => entry.workItem.id);
  }

  async getTestCase(id: number): Promise<AdoTestCase> {
    const data = await this.getJson<{
      id: number;
      fields: Record<string, string>;
    }>(`${this.baseUrl}/wit/workitems/${id}?api-version=${API_VERSION}`);

    const title = data.fields['System.Title'] ?? `Test Case ${id}`;
    const stepsXml = data.fields['Microsoft.VSTS.TCM.Steps'];

    return { id: data.id, title, steps: stepsXml ? parseStepsXml(stepsXml) : [] };
  }
}

/** ADO stores test steps as an XML blob in the Microsoft.VSTS.TCM.Steps field. */
export function parseStepsXml(xml: string): AdoTestStep[] {
  const parser = new XMLParser({ ignoreAttributes: false });
  const parsed = parser.parse(xml);

  const rawSteps = parsed?.steps?.step;
  if (!rawSteps) return [];

  const stepList = Array.isArray(rawSteps) ? rawSteps : [rawSteps];

  return stepList.map((step) => {
    const parts = step.parameterizedString;
    const partList = Array.isArray(parts) ? parts : [parts];
    const action = stripHtml(String(partList[0]?.['#text'] ?? partList[0] ?? ''));
    const expected = stripHtml(String(partList[1]?.['#text'] ?? partList[1] ?? ''));
    return { action, expected };
  });
}
