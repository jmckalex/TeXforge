-- Read by lua.tex through \directlua{dofile(...)}: Lua reading a project file.
-- Prints a two-column alignment of tide heights for one day.

local M2 = 2 * math.pi / 12.4206   -- principal lunar, radians per hour
local S2 = 2 * math.pi / 12.0      -- principal solar

local function height(hour)
  return 1.20 * math.cos(M2 * hour - 0.6) + 0.45 * math.cos(S2 * hour - 1.1)
end

tex.print([[$$\vbox{\halign{\hfil#\quad&\hfil#\cr]])
tex.print([[\bf hour&\bf height (m)\cr\noalign{\smallskip}]])
for hour = 0, 24, 2 do
  tex.print(string.format([[%d:00&%+.2f\cr]], hour, height(hour)))
end
tex.print([[}}$$]])
