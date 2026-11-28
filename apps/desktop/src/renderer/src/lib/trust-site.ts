import { createContext } from 'react'

/** BL-098 slice 2: lets an approval card save "don't ask again for this kind of action on this site" */
export type TrustSite = (site: string, category: string) => Promise<void>
export const TrustSiteContext = createContext<TrustSite | undefined>(undefined)
