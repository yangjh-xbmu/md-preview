export namespace main {

	export class ReviewStatus {
	    epoch: string;
	    revision: string;
	    pending: boolean;
	    updated: boolean;
	    cleared: boolean;
	    error?: string;

	    static createFrom(source: any = {}) {
	        return new ReviewStatus(source);
	    }

	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.epoch = source["epoch"];
	        this.revision = source["revision"];
	        this.pending = source["pending"];
	        this.updated = source["updated"];
	        this.cleared = source["cleared"];
	        this.error = source["error"];
	    }
	}
	export class PreviewPayload {
	    review?: ReviewStatus;
	    filePath: string;
	    sequence: number;
	    html: string;
	    version: string;
	    renderedAt: string;
	    error?: string;
	    frontmatter?: any;

	    static createFrom(source: any = {}) {
	        return new PreviewPayload(source);
	    }

	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.review = this.convertValues(source["review"], ReviewStatus);
	        this.filePath = source["filePath"];
	        this.sequence = source["sequence"];
	        this.html = source["html"];
	        this.version = source["version"];
	        this.renderedAt = source["renderedAt"];
	        this.error = source["error"];
	        this.frontmatter = source["frontmatter"];
	    }

		convertValues(a: any, classs: any, asMap: boolean = false): any {
		    if (!a) {
		        return a;
		    }
		    if (a.slice && a.map) {
		        return (a as any[]).map(elem => this.convertValues(elem, classs));
		    } else if ("object" === typeof a) {
		        if (asMap) {
		            for (const key of Object.keys(a)) {
		                a[key] = new classs(a[key]);
		            }
		            return a;
		        }
		        return new classs(a);
		    }
		    return a;
		}
	}
	export class ReviewBlock {
	    items?: number[];
	    start: number;
	    end: number;
	    html: string;
	    error?: string;

	    static createFrom(source: any = {}) {
	        return new ReviewBlock(source);
	    }

	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.items = source["items"];
	        this.start = source["start"];
	        this.end = source["end"];
	        this.html = source["html"];
	        this.error = source["error"];
	    }
	}
	export class ReviewHeading {
	    line: number;
	    title: string;

	    static createFrom(source: any = {}) {
	        return new ReviewHeading(source);
	    }

	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.line = source["line"];
	        this.title = source["title"];
	    }
	}
	export class ReviewPair {
	    baselineBlocks: ReviewBlock[];
	    shownBlocks: ReviewBlock[];
	    baselineHeadings: ReviewHeading[];
	    shownHeadings: ReviewHeading[];
	    baseline: string;
	    shown: string;
	    token: string;

	    static createFrom(source: any = {}) {
	        return new ReviewPair(source);
	    }

	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.baselineBlocks = this.convertValues(source["baselineBlocks"], ReviewBlock);
	        this.shownBlocks = this.convertValues(source["shownBlocks"], ReviewBlock);
	        this.baselineHeadings = this.convertValues(source["baselineHeadings"], ReviewHeading);
	        this.shownHeadings = this.convertValues(source["shownHeadings"], ReviewHeading);
	        this.baseline = source["baseline"];
	        this.shown = source["shown"];
	        this.token = source["token"];
	    }

		convertValues(a: any, classs: any, asMap: boolean = false): any {
		    if (!a) {
		        return a;
		    }
		    if (a.slice && a.map) {
		        return (a as any[]).map(elem => this.convertValues(elem, classs));
		    } else if ("object" === typeof a) {
		        if (asMap) {
		            for (const key of Object.keys(a)) {
		                a[key] = new classs(a[key]);
		            }
		            return a;
		        }
		        return new classs(a);
		    }
		    return a;
		}
	}

	export class UpdateSettings {
	    autoUpdateEnabled: boolean;

	    static createFrom(source: any = {}) {
	        return new UpdateSettings(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.autoUpdateEnabled = source["autoUpdateEnabled"];
	    }
	}
	export class UpdateStatus {
	    state: string;
	    currentVersion: string;
	    latestVersion: string;
	    message: string;
	    downloadedPath: string;
	    releaseURL: string;
	    checkedAt: string;
	
	    static createFrom(source: any = {}) {
	        return new UpdateStatus(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.state = source["state"];
	        this.currentVersion = source["currentVersion"];
	        this.latestVersion = source["latestVersion"];
	        this.message = source["message"];
	        this.downloadedPath = source["downloadedPath"];
	        this.releaseURL = source["releaseURL"];
	        this.checkedAt = source["checkedAt"];
	    }
	}

}

